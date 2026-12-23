import React, { useMemo, useState } from 'react';

const DEFAULT_DURATION_MS = 320;
const DIGIT_ROWS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
const numberFormatterCache = new Map();

const getNumberFormatter = (formatOptions) => {
  const key = formatOptions ? JSON.stringify(formatOptions) : '';
  let formatter = numberFormatterCache.get(key);
  if (!formatter) {
    formatter = new Intl.NumberFormat(undefined, formatOptions);
    if (numberFormatterCache.size >= 32) {
      numberFormatterCache.clear();
    }
    numberFormatterCache.set(key, formatter);
  }
  return formatter;
};

const toTokenList = (num, formatOptions) => {
  const safe = Number.isFinite(num) ? (Object.is(num, -0) ? 0 : num) : 0;
  const parts = getNumberFormatter(formatOptions).formatToParts(safe);

  // Count total integer digits and group positions from the right so place values stay paired across magnitude shifts
  const intChars = [];
  const fracChars = [];
  let inFraction = false;
  let prefixSign = '';

  for (const part of parts) {
    if (part.type === 'minusSign' || part.type === 'plusSign') {
      prefixSign += part.value;
    } else if (part.type === 'decimal') {
      inFraction = true;
    } else if (part.type === 'integer') {
      for (let i = 0; i < part.value.length; i++) {
        intChars.push({ type: 'digit', char: part.value[i] });
      }
    } else if (part.type === 'group') {
      intChars.push({ type: 'sep', char: part.value });
    } else if (part.type === 'fraction') {
      for (let i = 0; i < part.value.length; i++) {
        fracChars.push({ type: 'digit', char: part.value[i] });
      }
    } else if (!inFraction) {
      intChars.push({ type: 'sep', char: part.value });
    } else {
      fracChars.push({ type: 'sep', char: part.value });
    }
  }

  const tokens = [];
  if (prefixSign) {
    tokens.push({ key: 'sign', type: 'sep', char: prefixSign });
  }

  // Assign stable right-aligned keys to integer digits and separators
  let placeFromRight = 0;
  const keyedInt = new Array(intChars.length);
  for (let i = intChars.length - 1; i >= 0; i--) {
    const item = intChars[i];
    if (item.type === 'digit') {
      keyedInt[i] = { key: `int-${placeFromRight}`, type: 'digit', digit: Number(item.char) };
      placeFromRight++;
    } else {
      keyedInt[i] = { key: `grp-${placeFromRight}`, type: 'sep', char: item.char };
    }
  }
  for (let i = 0; i < keyedInt.length; i++) {
    tokens.push(keyedInt[i]);
  }

  if (fracChars.length > 0) {
    const decPart = parts.find((p) => p.type === 'decimal');
    tokens.push({ key: 'dec', type: 'sep', char: decPart ? decPart.value : '.' });
    let fracIdx = 0;
    for (let i = 0; i < fracChars.length; i++) {
      const item = fracChars[i];
      if (item.type === 'digit') {
        tokens.push({ key: `frac-${fracIdx}`, type: 'digit', digit: Number(item.char) });
        fracIdx++;
      } else {
        tokens.push({ key: `fsep-${i}`, type: 'sep', char: item.char });
      }
    }
  }

  let plainText = '';
  for (let i = 0; i < parts.length; i++) {
    plainText += parts[i].value;
  }
  return { tokens, plainText };
};

const RollingDigit = React.memo(({ digit, duration, enterClass }) => (
  <span className={`rolling-digit-window${enterClass}`} aria-hidden="true">
    <span
      className="rolling-digit-strip"
      style={{
        transform: `translate3d(0, -${digit * 10}%, 0)`,
        transitionDuration: `${duration}ms`,
      }}
    >
      {DIGIT_ROWS.map((d) => (
        <span key={d} className="rolling-digit-cell">
          {d}
        </span>
      ))}
    </span>
  </span>
));

/**
 * Vertically rolling digit-reel (odometer) number display.
 * Keys digit slots by place value relative to the decimal point so unchanged places stay steady while digits roll up/down.
 */
export const RollingNumber = React.memo(({
  value,
  formatOptions,
  prefix = '',
  suffix = '',
  duration = DEFAULT_DURATION_MS,
  className = '',
  style,
}) => {
  const numericValue = Number.isFinite(Number(value)) ? Number(value) : 0;
  const { tokens, plainText } = useMemo(
    () => toTokenList(numericValue, formatOptions),
    [numericValue, formatOptions]
  );

  const [prevSnap, setPrevSnap] = useState(() => ({
    value: numericValue,
    keys: new Set(tokens.map((t) => t.key)),
    enterKeys: new Set(),
    dir: 1,
  }));

  if (numericValue !== prevSnap.value) {
    const nextKeys = new Set(tokens.map((t) => t.key));
    const enterKeys = new Set();
    for (const key of nextKeys) {
      if (!prevSnap.keys.has(key)) enterKeys.add(key);
    }
    setPrevSnap({
      value: numericValue,
      keys: nextKeys,
      enterKeys,
      dir: numericValue >= prevSnap.value ? 1 : -1,
    });
  }

  const slotEnterClass = prevSnap.dir >= 0 ? ' rolling-slot-enter-up' : ' rolling-slot-enter-down';

  return (
    <span
      className={`rolling-number${className ? ` ${className}` : ''}`}
      style={style}
      aria-label={`${prefix}${plainText}${suffix}`}
    >
      {prefix && <span className="rolling-affix" aria-hidden="true">{prefix}</span>}
      {tokens.map((tok) => {
        const enterClass = prevSnap.enterKeys.has(tok.key) ? slotEnterClass : '';
        return tok.type === 'digit' ? (
          <RollingDigit
            key={tok.key}
            digit={tok.digit}
            duration={duration}
            enterClass={enterClass}
          />
        ) : (
          <span key={tok.key} className={`rolling-sep${enterClass}`} aria-hidden="true">
            {tok.char}
          </span>
        );
      })}
      {suffix && <span className="rolling-affix" aria-hidden="true">{suffix}</span>}
    </span>
  );
});
