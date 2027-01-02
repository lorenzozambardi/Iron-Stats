import { foldService } from '@codemirror/language';
import { StateField } from '@codemirror/state';
import { isDateLine, isDatesBlockLine, isDatesHeader, isSkipLine } from '../parser';

const OLD_WORD_RE = /\bold\s+/gi;
const OLD_DETECT_RE = /\bold\s/i;

export const isSetLine = (str) => {
  if (!str) return false;
  const trimmed = str.split('--')[0].trim();
  if (isDateLine(trimmed) || trimmed.includes('|')) return false;
  const noOld = OLD_DETECT_RE.test(trimmed) ? trimmed.replace(OLD_WORD_RE, '').trim() : trimmed;
  if (!noOld || !/\d/.test(noOld)) return false;
  if (/(?:^|\s)-?[\d.]+(?:\/-?[\d.]+)*\s*\.\./.test(noOld)) return true;
  if (/^-?[\d.]+\s*,\s*\d{2,4}[/-]\d{2}[/-]\d{2,4}$/.test(noOld)) return true;
  return /^[\d().+/@,\sLR]+$/i.test(noOld);
};

const foldRangesCache = new WeakMap();

const computeFoldMap = (doc) => {
  const map = new Map();
  const headerStack = []; // { lineNum, lineTo, level, lastNonEmptyTo }
  let openDates = null; // { lineNum, lineTo, lastDateTo }
  let openExercise = null; // { lineNum, lineTo, lastSetTo }

  const closeHeadersAtOrAboveLevel = (minLevel) => {
    while (headerStack.length > 0 && headerStack[headerStack.length - 1].level >= minLevel) {
      const h = headerStack.pop();
      if (h.lastNonEmptyTo !== null) {
        map.set(h.lineNum, { from: h.lineTo, to: h.lastNonEmptyTo });
      }
    }
  };

  const closeOpenDates = () => {
    if (openDates) {
      if (openDates.lastDateTo !== null) {
        map.set(openDates.lineNum, { from: openDates.lineTo, to: openDates.lastDateTo });
      }
      openDates = null;
    }
  };

  const closeOpenExercise = () => {
    if (openExercise) {
      if (openExercise.lastSetTo !== null) {
        map.set(openExercise.lineNum, { from: openExercise.lineTo, to: openExercise.lastSetTo });
      }
      openExercise = null;
    }
  };

  for (let ln = 1; ln <= doc.lines; ln++) {
    const line = doc.line(ln);
    const text = line.text.trim();
    if (!text) continue;

    // 1. Check if an active Dates: block continues or closes
    if (openDates) {
      if (isDatesBlockLine(text)) {
        openDates.lastDateTo = line.to;
        for (let i = 0; i < headerStack.length; i++) {
          headerStack[i].lastNonEmptyTo = line.to;
        }
        continue;
      }
      closeOpenDates();
    }

    // 2. Markdown Header: starts with '#'
    if (text.startsWith('#')) {
      closeOpenExercise();
      const match = text.match(/^(#+)/);
      const headerLevel = match ? match[1].length : 1;
      closeHeadersAtOrAboveLevel(headerLevel);
      for (let i = 0; i < headerStack.length; i++) {
        headerStack[i].lastNonEmptyTo = line.to;
      }
      headerStack.push({ lineNum: ln, lineTo: line.to, level: headerLevel, lastNonEmptyTo: null });
      continue;
    }

    // Update lastNonEmptyTo for all enclosing headers
    for (let i = 0; i < headerStack.length; i++) {
      headerStack[i].lastNonEmptyTo = line.to;
    }

    // 3. Session Dates Block: "Dates:"
    if (isDatesHeader(text)) {
      closeOpenExercise();
      openDates = { lineNum: ln, lineTo: line.to, lastDateTo: null };
      continue;
    }

    // 4. Override or Set line vs Exercise Header
    const lower = text.toLowerCase();
    const isOverride = lower.startsWith('override:');
    if (isOverride) {
      closeOpenExercise();
      continue;
    }

    if (isSetLine(text) || isSkipLine(text)) {
      if (openExercise) {
        openExercise.lastSetTo = line.to;
      }
      continue;
    }

    // 5. Exercise Header (not '#', not 'override:', not 'Dates:', not a date line, not a set line)
    if (!isDateLine(text)) {
      closeOpenExercise();
      openExercise = { lineNum: ln, lineTo: line.to, lastSetTo: null };
    } else {
      closeOpenExercise();
    }
  }

  closeOpenDates();
  closeOpenExercise();
  closeHeadersAtOrAboveLevel(0);

  return map;
};

const isStructuralFoldLine = (text) => {
  const trimmed = text.trim();
  if (!trimmed) return true;
  if (trimmed.startsWith('#') || isDatesHeader(trimmed) || isDatesBlockLine(trimmed)) return true;
  if (trimmed.toLowerCase().startsWith('override:')) return true;
  return !isSetLine(trimmed);
};

export const foldMapField = StateField.define({
  create(state) {
    const map = computeFoldMap(state.doc);
    foldRangesCache.set(state.doc, map);
    return map;
  },
  update(prevMap, tr) {
    if (!tr.docChanged) return prevMap;
    let canShift = true;
    let shiftAfter = Infinity;
    let totalDelta = 0;
    let changeCount = 0;

    tr.changes.iterChanges((fromA, toA, fromB, toB, inserted) => {
      changeCount++;
      if (!canShift || changeCount > 1) {
        canShift = false;
        return;
      }
      const lineA = tr.startState.doc.lineAt(fromA);
      const lineAEnd = tr.startState.doc.lineAt(toA);
      if (lineA.number !== lineAEnd.number || inserted.lines > 1) {
        canShift = false;
        return;
      }
      const lineB = tr.state.doc.line(lineA.number);
      if (isStructuralFoldLine(lineA.text) || isStructuralFoldLine(lineB.text)) {
        canShift = false;
        return;
      }
      shiftAfter = lineA.from;
      totalDelta = (toB - fromB) - (toA - fromA);
    });

    if (canShift && changeCount === 1) {
      let nextMap;
      if (totalDelta === 0) {
        nextMap = prevMap;
      } else {
        nextMap = new Map();
        for (const [ln, range] of prevMap.entries()) {
          nextMap.set(ln, {
            from: range.from >= shiftAfter ? range.from + totalDelta : range.from,
            to: range.to >= shiftAfter ? range.to + totalDelta : range.to,
          });
        }
      }
      foldRangesCache.set(tr.state.doc, nextMap);
      return nextMap;
    }

    const map = computeFoldMap(tr.state.doc);
    foldRangesCache.set(tr.state.doc, map);
    return map;
  },
});

export const customFoldService = foldService.of((state, lineStart) => {
  let map = state.field(foldMapField, false) || foldRangesCache.get(state.doc);
  if (!map) {
    map = computeFoldMap(state.doc);
    foldRangesCache.set(state.doc, map);
  }
  const line = state.doc.lineAt(lineStart);
  return map.get(line.number) || null;
});
