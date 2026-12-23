import { useState, useRef, useEffect, useCallback, useMemo } from 'react';

const mod = (n, m) => ((n % m) + m) % m;

let measureCtx = null;
const measureLabelWidth = (text) => {
  if (typeof document === 'undefined') return String(text).length * 8;
  if (!measureCtx) {
    const canvas = document.createElement('canvas');
    measureCtx = canvas.getContext('2d');
  }
  if (!measureCtx) return String(text).length * 8;
  measureCtx.font = '600 13px Inter, -apple-system, BlinkMacSystemFont, sans-serif';
  return measureCtx.measureText(String(text)).width;
};

/**
 * Minimal lateral (horizontal) circular lock-wheel picker.
 * Selected item is centered in white; neighbors left/right fade out in grayer shades.
 */
export const LockWheelPicker = ({ label, options, value, onChange, itemWidth = 84, gap = null, circular = true, style }) => {
  const containerRef = useRef(null);

  const count = options.length;
  const activeIdx = Math.max(0, options.findIndex(o => String(o.value) === String(value)));

  const [virtualIdx, setVirtualIdx] = useState(activeIdx);
  const [isDragging, setIsDragging] = useState(false);
  const dragRef = useRef({ active: false, startX: 0, startVirtual: activeIdx, moved: false });
  const virtualRef = useRef(activeIdx);

  useEffect(() => {
    virtualRef.current = virtualIdx;
  }, [virtualIdx]);

  // Sync virtualIdx when external value changes (and not dragging)
  useEffect(() => {
    if (dragRef.current.active || count === 0) return;
    if (!circular) {
      if (Math.round(virtualRef.current) !== activeIdx) {
        virtualRef.current = activeIdx;
        setVirtualIdx(activeIdx);
      }
      return;
    }
    const currentMod = mod(Math.round(virtualRef.current), count);
    if (currentMod !== activeIdx) {
      let diff = activeIdx - currentMod;
      if (diff > count / 2) diff -= count;
      if (diff < -count / 2) diff += count;
      const nextV = Math.round(virtualRef.current) + diff;
      virtualRef.current = nextV;
      setVirtualIdx(nextV);
    }
  }, [activeIdx, count, circular]);

  const commitStep = useCallback((targetVirtual) => {
    if (count === 0) return;
    const snapped = circular
      ? Math.round(targetVirtual)
      : Math.max(0, Math.min(count - 1, Math.round(targetVirtual)));
    virtualRef.current = snapped;
    setVirtualIdx(snapped);
    const nextOption = options[circular ? mod(snapped, count) : snapped];
    if (nextOption && String(nextOption.value) !== String(value)) {
      onChange(nextOption.value);
    }
  }, [count, options, value, onChange, circular]);

  // Non-passive wheel listener so spinning the dial doesn't scroll the page
  useEffect(() => {
    const el = containerRef.current;
    if (!el || count <= 1) return;
    let wheelAccum = 0;
    const onWheel = (e) => {
      e.preventDefault();
      e.stopPropagation();
      const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
      wheelAccum += delta;
      if (Math.abs(wheelAccum) >= 70) {
        const dir = wheelAccum > 0 ? 1 : -1;
        wheelAccum = 0;
        commitStep(Math.round(virtualRef.current) + dir);
      }
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [count, commitStep]);

  const handlePointerDown = (e) => {
    if (count <= 1) return;
    dragRef.current = {
      active: true,
      startX: e.clientX,
      startVirtual: virtualRef.current,
      moved: false,
      pointerId: e.pointerId
    };
    setIsDragging(true);
  };

  const dragStepPx = Math.max(56, itemWidth * 1.35);

  const wheelRafRef = useRef(null);
  const pendingVirtualRef = useRef(null);

  useEffect(() => () => {
    if (wheelRafRef.current !== null) cancelAnimationFrame(wheelRafRef.current);
  }, []);

  const handlePointerMove = (e) => {
    if (!dragRef.current.active) return;
    if (dragRef.current.pointerId !== undefined && e.pointerId !== dragRef.current.pointerId) return;
    const dx = e.clientX - dragRef.current.startX;
    if (Math.abs(dx) > 4) {
      if (!dragRef.current.moved) {
        dragRef.current.moved = true;
        if (!e.currentTarget.hasPointerCapture(e.pointerId)) {
          try {
            e.currentTarget.setPointerCapture(e.pointerId);
          } catch {
            // Ignore capture errors on synthetic/cancelled pointers
          }
        }
      }
    }
    if (!dragRef.current.moved) return;
    const rawNext = dragRef.current.startVirtual - dx / dragStepPx;
    const nextV = circular ? rawNext : Math.max(-0.25, Math.min(count - 0.75, rawNext));
    virtualRef.current = nextV;
    pendingVirtualRef.current = nextV;
    if (wheelRafRef.current === null) {
      wheelRafRef.current = requestAnimationFrame(() => {
        wheelRafRef.current = null;
        if (pendingVirtualRef.current !== null) {
          setVirtualIdx(pendingVirtualRef.current);
        }
      });
    }
  };

  const handlePointerUp = (e) => {
    if (!dragRef.current.active) return;
    if (dragRef.current.pointerId !== undefined && e.pointerId !== dragRef.current.pointerId) return;
    const didMove = dragRef.current.moved;
    dragRef.current.active = false;
    dragRef.current.pointerId = undefined;
    setIsDragging(false);
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // Ignore capture release errors
    }
    if (didMove) {
      commitStep(virtualRef.current);
    }
  };

  // When gap is set, compute cumulative center positions so visual gaps between words are identical
  const linearCenters = useMemo(() => {
    if (gap === null || count === 0) return null;
    const widths = options.map(o => measureLabelWidth(o.label));
    const pos = [0];
    for (let i = 1; i < count; i++) {
      pos.push(pos[i - 1] + (widths[i - 1] + widths[i]) / 2 + gap);
    }
    return { pos, widths };
  }, [gap, options, count]);

  if (count === 0) return null;

  const baseCenter = Math.round(virtualIdx);
  const fracOffset = virtualIdx - baseCenter;
  const offsets = count === 1 ? [0] : [-3, -2, -1, 0, 1, 2, 3];

  const interpLinearX = (vIdx) => {
    if (!linearCenters) return vIdx * itemWidth;
    const { pos } = linearCenters;
    if (vIdx <= 0) return pos[0] + vIdx * itemWidth;
    if (vIdx >= count - 1) return pos[count - 1] + (vIdx - (count - 1)) * itemWidth;
    const lo = Math.floor(vIdx);
    const t = vIdx - lo;
    return pos[lo] + t * (pos[lo + 1] - pos[lo]);
  };

  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: '10px', width: '100%', ...style }}>
      {label && (
        <span style={{
          fontSize: '0.68rem',
          fontWeight: 700,
          textTransform: 'uppercase',
          letterSpacing: '0.06em',
          color: 'var(--text-primary)',
          whiteSpace: 'nowrap',
          minWidth: '92px',
          flexShrink: 0,
          userSelect: 'none'
        }}>
          {label}
        </span>
      )}
      <div
        ref={containerRef}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        style={{
          position: 'relative',
          flex: 1,
          minWidth: 0,
          height: '28px',
          overflow: 'hidden',
          cursor: count > 1 ? (isDragging ? 'grabbing' : 'ew-resize') : 'default',
          touchAction: 'none',
          userSelect: 'none',
        }}
      >
        {offsets.map((rel) => {
          const slotIdx = baseCenter + rel;
          if (!circular && (slotIdx < 0 || slotIdx >= count)) return null;
          const optIdx = circular ? mod(slotIdx, count) : slotIdx;
          const opt = options[optIdx];
          const dist = Math.abs(rel - fracOffset);
          const isCenter = dist < 0.45;

          const opacity = Math.max(0.18, 1 - dist * 0.36);
          const scale = Math.max(0.84, 1 - dist * 0.07);
          const color = isCenter
            ? 'var(--text-primary)'
            : dist < 1.35
              ? 'var(--text-secondary)'
              : 'var(--text-muted)';
          const xPx = linearCenters
            ? linearCenters.pos[optIdx] - interpLinearX(virtualIdx)
            : (rel - fracOffset) * itemWidth;
          const slotWidth = linearCenters ? Math.ceil(linearCenters.widths[optIdx] + 8) : itemWidth;

          return (
            <div
              key={`${rel}-${optIdx}`}
              onClick={() => {
                if (!dragRef.current.moved && rel !== 0 && count > 1) {
                  commitStep(baseCenter + rel);
                }
              }}
              style={{
                position: 'absolute',
                left: '50%',
                top: 0,
                height: '28px',
                width: `${slotWidth}px`,
                transform: `translateX(calc(-50% + ${xPx}px)) scale(${scale})`,
                transition: isDragging ? 'none' : 'transform 160ms cubic-bezier(0.22, 1, 0.36, 1), opacity 160ms ease',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                padding: '0 4px',
                fontSize: isCenter ? '0.82rem' : '0.74rem',
                fontWeight: isCenter ? 700 : 500,
                color,
                opacity,
                whiteSpace: 'nowrap',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                cursor: rel !== 0 && count > 1 ? 'pointer' : 'inherit'
              }}
              title={opt.label}
            >
              {opt.label}
            </div>
          );
        })}
      </div>
    </div>
  );
};

/**
 * Dual-thumb week interval slider.
 */
export const DualWeekSlider = ({
  weeks = [],
  fromVal,
  toVal,
  onChange,
  label = 'Microcycles',
  accentColor = 'var(--accent-primary)'
}) => {
  const trackRef = useRef(null);
  const [draggingThumb, setDraggingThumb] = useState(null);
  const dragStateRef = useRef({ thumb: null, fromIdx: 0, toIdx: 0, pendingOverlap: false, startX: 0, rect: null });

  const maxIdx = Math.max(0, weeks.length - 1);
  const resolvedFrom = fromVal === 'all' ? 0 : Math.max(0, weeks.indexOf(parseInt(fromVal, 10)));
  const toFoundIdx = weeks.indexOf(parseInt(toVal, 10));
  const resolvedTo = toVal === 'all' ? maxIdx : (toFoundIdx === -1 ? maxIdx : toFoundIdx);
  const fromIdx = Math.min(resolvedFrom, resolvedTo);
  const toIdx = Math.max(resolvedFrom, resolvedTo);

  const emitRange = useCallback((fIdx, tIdx) => {
    if (weeks.length === 0) return;
    if (fIdx <= 0 && tIdx >= maxIdx) {
      onChange('all', 'all');
    } else {
      onChange(String(weeks[fIdx]), String(weeks[tIdx]));
    }
  }, [weeks, maxIdx, onChange]);

  const idxFromClientX = useCallback((clientX, cachedRect = null) => {
    const rect = cachedRect || trackRef.current?.getBoundingClientRect();
    if (!rect || maxIdx <= 0) return 0;
    const frac = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
    return Math.round(frac * maxIdx);
  }, [maxIdx]);

  const handlePointerDown = (e) => {
    if (weeks.length <= 1) return;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore capture errors on synthetic/cancelled pointers
    }
    const rect = trackRef.current?.getBoundingClientRect() || null;
    const thumbAttr = e.target.getAttribute('data-thumb');
    const clickIdx = idxFromClientX(e.clientX, rect);

    let activeThumb = thumbAttr;
    let pendingOverlap = false;
    if (fromIdx === toIdx) {
      if (toIdx === maxIdx) {
        activeThumb = 'from';
      } else if (fromIdx === 0) {
        activeThumb = 'to';
      } else if (thumbAttr || clickIdx === fromIdx) {
        pendingOverlap = true;
        activeThumb = 'to';
      } else {
        activeThumb = clickIdx < fromIdx ? 'from' : 'to';
      }
    } else if (!activeThumb) {
      const distFrom = Math.abs(clickIdx - fromIdx);
      const distTo = Math.abs(clickIdx - toIdx);
      if (distFrom === distTo) {
        activeThumb = clickIdx < fromIdx ? 'from' : 'to';
      } else {
        activeThumb = distFrom < distTo ? 'from' : 'to';
      }
    }

    dragStateRef.current = { thumb: activeThumb, pointerId: e.pointerId, fromIdx, toIdx, pendingOverlap, startX: e.clientX, rect };
    setDraggingThumb(activeThumb);

    if (!thumbAttr) {
      if (activeThumb === 'from') {
        const nextF = Math.min(clickIdx, toIdx);
        dragStateRef.current.fromIdx = nextF;
        emitRange(nextF, toIdx);
      } else {
        const nextT = Math.max(clickIdx, fromIdx);
        dragStateRef.current.toIdx = nextT;
        emitRange(fromIdx, nextT);
      }
    }
  };

  const handlePointerMove = (e) => {
    const st = dragStateRef.current;
    if (!st.thumb || (st.pointerId !== undefined && e.pointerId !== st.pointerId)) return;
    if (st.pendingOverlap) {
      const dx = e.clientX - st.startX;
      if (Math.abs(dx) < 2) return;
      st.thumb = dx < 0 ? 'from' : 'to';
      st.pendingOverlap = false;
      setDraggingThumb(st.thumb);
    }
    const idx = idxFromClientX(e.clientX, st.rect);
    if (st.thumb === 'from') {
      const nextF = Math.min(idx, st.toIdx);
      if (nextF !== st.fromIdx) {
        st.fromIdx = nextF;
        emitRange(nextF, st.toIdx);
      }
    } else {
      const nextT = Math.max(idx, st.fromIdx);
      if (nextT !== st.toIdx) {
        st.toIdx = nextT;
        emitRange(st.fromIdx, nextT);
      }
    }
  };

  const handlePointerUp = (e) => {
    const st = dragStateRef.current;
    if (!st.thumb || (st.pointerId !== undefined && e.pointerId !== st.pointerId)) return;
    st.thumb = null;
    st.pointerId = undefined;
    setDraggingThumb(null);
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // Ignore capture release errors
    }
  };

  if (weeks.length === 0) return null;

  const isAll = fromVal === 'all' && toVal === 'all';
  const prioritizeFrom = fromIdx === toIdx && toIdx === maxIdx;
  const leftPct = maxIdx > 0 ? (fromIdx / maxIdx) * 100 : 0;
  const rightPct = maxIdx > 0 ? (toIdx / maxIdx) * 100 : 100;
  const rangeText = weeks.length === 1
    ? `m${weeks[0]}`
    : isAll
      ? `All (m${weeks[0]}–m${weeks[maxIdx]})`
      : fromIdx === toIdx
        ? `m${weeks[fromIdx]}`
        : `m${weeks[fromIdx]}–m${weeks[toIdx]}`;

  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: '10px', width: '100%' }}>
      <span style={{
        fontSize: '0.68rem',
        fontWeight: 700,
        textTransform: 'uppercase',
        letterSpacing: '0.06em',
        color: 'var(--text-primary)',
        whiteSpace: 'nowrap',
        minWidth: '92px',
        flexShrink: 0,
        userSelect: 'none'
      }}>
        {label}
      </span>

      <div style={{ flex: 1, minWidth: 0, display: 'flex', alignItems: 'center', gap: '10px' }}>
        <div
          ref={trackRef}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          style={{
            position: 'relative',
            flex: 1,
            height: '24px',
            display: 'flex',
            alignItems: 'center',
            cursor: weeks.length > 1 ? 'pointer' : 'default',
            touchAction: 'none',
            userSelect: 'none'
          }}
        >
          <div style={{
            position: 'absolute',
            left: 0,
            right: 0,
            height: '4px',
            borderRadius: '99px',
            background: 'rgba(255, 255, 255, 0.14)'
          }} />

          <div style={{
            position: 'absolute',
            left: `${leftPct}%`,
            width: `${Math.max(0, rightPct - leftPct)}%`,
            height: '4px',
            borderRadius: '99px',
            background: accentColor,
          }} />

          {weeks.length > 1 && (
            <div
              data-thumb="from"
              style={{
                position: 'absolute',
                left: `${leftPct}%`,
                width: '14px',
                height: '14px',
                borderRadius: '50%',
                background: 'var(--text-primary)',
                border: `2px solid ${accentColor}`,
                boxShadow: '0 1px 6px rgba(0,0,0,0.6)',
                transform: `translateX(-50%) scale(${draggingThumb === 'from' ? 1.28 : 1})`,
                transition: draggingThumb === 'from' ? 'none' : 'transform 100ms ease',
                zIndex: draggingThumb === 'from' ? 5 : (prioritizeFrom ? 4 : 3),
                cursor: 'grab'
              }}
            />
          )}

          {weeks.length > 1 && (
            <div
              data-thumb="to"
              style={{
                position: 'absolute',
                left: `${rightPct}%`,
                width: '14px',
                height: '14px',
                borderRadius: '50%',
                background: 'var(--text-primary)',
                border: `2px solid ${accentColor}`,
                boxShadow: '0 1px 6px rgba(0,0,0,0.6)',
                transform: `translateX(-50%) scale(${draggingThumb === 'to' ? 1.28 : 1})`,
                transition: draggingThumb === 'to' ? 'none' : 'transform 100ms ease',
                zIndex: draggingThumb === 'to' ? 5 : (prioritizeFrom ? 2 : 3),
                cursor: 'grab'
              }}
            />
          )}
        </div>

        <span style={{ fontSize: '0.75rem', fontWeight: 600, color: 'var(--text-primary)', whiteSpace: 'nowrap', flexShrink: 0, minWidth: '84px', textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
          {rangeText}
        </span>
      </div>
    </div>
  );
};

/** Pointer-draggable ROM scrubber styled to match DualWeekSlider. */
export const TensionRomSlider = ({
  value,
  onChange,
  leftLabel = 'Stretch',
  rightLabel = 'Contract',
  ariaLabel = 'Range of motion percentage',
}) => {
  const trackRef = useRef(null);
  const trackRectRef = useRef(null);
  const activePointerIdRef = useRef(null);
  const [dragging, setDragging] = useState(false);

  const updateFromClientX = useCallback((clientX) => {
    const rect = trackRectRef.current || trackRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return;
    const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
    onChange(Math.round(ratio * 100));
  }, [onChange]);

  const handlePointerDown = (e) => {
    e.preventDefault();
    activePointerIdRef.current = e.pointerId;
    if (trackRef.current) {
      trackRectRef.current = trackRef.current.getBoundingClientRect();
    }
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore capture errors on synthetic/cancelled pointers
    }
    setDragging(true);
    updateFromClientX(e.clientX);
  };

  const handlePointerMove = (e) => {
    if (!dragging || (activePointerIdRef.current !== null && e.pointerId !== activePointerIdRef.current)) return;
    updateFromClientX(e.clientX);
  };

  const handlePointerUp = (e) => {
    if (activePointerIdRef.current !== null && e.pointerId !== activePointerIdRef.current) return;
    activePointerIdRef.current = null;
    trackRectRef.current = null;
    setDragging(false);
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // Ignore capture release errors
    }
  };

  const handleKeyDown = (e) => {
    const step = e.shiftKey ? 10 : 1;
    let next = null;
    if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
      next = Math.max(0, value - step);
    } else if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
      next = Math.min(100, value + step);
    } else if (e.key === 'Home') {
      next = 0;
    } else if (e.key === 'End') {
      next = 100;
    }
    if (next !== null) {
      e.preventDefault();
      onChange(next);
    }
  };

  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
      {leftLabel && (
        <span style={{ fontSize: '0.68rem', color: 'var(--text-muted)', fontWeight: 500, userSelect: 'none', fontVariantNumeric: 'tabular-nums' }}>
          {leftLabel}
        </span>
      )}
      <div
        ref={trackRef}
        role="slider"
        tabIndex={0}
        aria-label={ariaLabel}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={value}
        onKeyDown={handleKeyDown}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        style={{
          position: 'relative',
          flex: 1,
          height: '26px',
          display: 'flex',
          alignItems: 'center',
          touchAction: 'none',
          cursor: 'pointer',
        }}
      >
        <div
          style={{
            position: 'relative',
            width: '100%',
            height: '4px',
            borderRadius: '999px',
            background: 'rgba(255, 255, 255, 0.14)',
          }}
        >
          <div
            style={{
              position: 'absolute',
              left: 0,
              top: 0,
              height: '100%',
              width: `${value}%`,
              borderRadius: '999px',
              background: 'var(--accent-primary)',
            }}
          />
          <div
            style={{
              position: 'absolute',
              left: `${value}%`,
              top: '50%',
              width: '15px',
              height: '15px',
              borderRadius: '50%',
              background: 'var(--text-primary)',
              border: '2px solid var(--accent-primary)',
              boxShadow: '0 1px 4px rgba(0, 0, 0, 0.45)',
              transform: `translate(-50%, -50%) scale(${dragging ? 1.15 : 1})`,
              transition: dragging ? 'none' : 'transform 0.12s ease',
            }}
          />
        </div>
      </div>
      {rightLabel && (
        <span style={{ fontSize: '0.68rem', color: 'var(--text-muted)', fontWeight: 500, userSelect: 'none', fontVariantNumeric: 'tabular-nums' }}>
          {rightLabel}
        </span>
      )}
    </div>
  );
};
