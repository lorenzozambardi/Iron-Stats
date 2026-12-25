import { memo, useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { Calendar, ChevronDown, ChevronRight, Minus, Plus, Trash2 } from 'lucide-react';
import { MUSCLES, isDateLine, isDatesBlockLine, isDatesHeader, isSkipLine } from '../parser';
import {
  SM_BENCH_MAX_ANGLE,
  SM_BENCH_MIN_ANGLE,
  evaluateSmBenchFunctional,
  formatSmBenchName,
  getBenchAngleZoneLabel,
  normalizeBenchAngle,
  parseSmBenchAngle,
} from '../benchAngleModel';
import { formatLogbookSpaces } from '../formatLogbook';
import { isSetLine } from './customFoldService';
import { formatTodayDDMMYYYY } from './editorSnippets';

function getExerciseWeekNumbers(weeks, sessionDates) {
  const skipWeeks = new Set();
  if (Array.isArray(sessionDates)) {
    sessionDates.forEach((d, idx) => {
      if (isSkipLine(d)) skipWeeks.add(idx + 1);
    });
  }
  const nums = [];
  let wkNum = 1;
  for (const wk of weeks) {
    if (wk.skipped) {
      nums.push(wkNum);
      wkNum++;
    } else {
      while (skipWeeks.has(wkNum)) wkNum++;
      nums.push(wkNum);
      wkNum++;
    }
  }
  return nums;
}

function parseSetLineToSets(line) {
  if (!line || !line.trim()) return { sets: [], comment: '' };
  const commentIdx = line.indexOf('--');
  const setPart = commentIdx === -1 ? line.trim() : line.slice(0, commentIdx).trim();
  const comment = commentIdx === -1 ? '' : line.slice(commentIdx).trim();
  const rawSets = setPart.split(',');
  return {
    sets: rawSets.map(s => s.trim()).filter(s => s.length > 0),
    comment,
  };
}

function parseLogbookToStructure(text) {
  if (!text) return [];
  const lines = text.split('\n');
  const sessions = [];
  let currentSession = null;
  let currentExercise = null;
  let inDatesBlock = false;

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i];
    const line = rawLine.trim();

    if (!line) continue;

    if (line.startsWith('#')) {
      currentSession = {
        title: line,
        dates: [],
        exercises: []
      };
      sessions.push(currentSession);
      currentExercise = null;
      inDatesBlock = false;
      continue;
    }

    if (!currentSession) {
      currentSession = { title: '# 1', dates: [], exercises: [] };
      sessions.push(currentSession);
    }

    if (isDatesHeader(line)) {
      inDatesBlock = true;
      currentExercise = null;
      continue;
    }

    if (inDatesBlock) {
      if (isDatesBlockLine(line)) {
        currentSession.dates.push(line);
        continue;
      }
      inDatesBlock = false;
    }

    const lineNoComment = line.split('--')[0];
    const lineNoCommentTrim = lineNoComment.trim();
    const isSkip = isSkipLine(line);
    const isSet = isSetLine(line);

    if (!isSet && !isSkip && !isDateLine(lineNoCommentTrim) && !line.toLowerCase().startsWith('override:')) {
      const parts = line.split('|').map(p => p.trim());
      const exName = parts[0];
      const rest = parts.length > 1 ? parts[1] : '';
      const restStr = parts.slice(2).join(' | ');

      let tempo = '';
      let note = restStr;
      const tempoMatch = restStr.match(/\b(\d+(?:\.\d+)?\s*-\s*\d+(?:\.\d+)?\s*-\s*\d+(?:\.\d+)?\s*-\s*\d+(?:\.\d+)?)\b/);
      if (tempoMatch) {
        tempo = tempoMatch[1].replace(/\s+/g, '');
        note = restStr.replace(tempoMatch[0], '').replace(/^[\s,|,-]+|[\s,|,-]+$/g, '').trim();
      }

      currentExercise = {
        name: exName,
        rest: rest,
        tempo: tempo,
        note: note,
        weeks: []
      };
      currentSession.exercises.push(currentExercise);
    } else if (currentExercise && isSkip) {
      const commentIdx = line.indexOf('--');
      const comment = commentIdx === -1 ? '' : line.slice(commentIdx).trim();
      currentExercise.weeks.push({
        skipped: true,
        sets: [],
        ...(comment ? { comment } : {}),
      });
    } else if (currentExercise && isSet) {
      const { sets: parsedSets, comment } = parseSetLineToSets(line);
      currentExercise.weeks.push({
        sets: parsedSets.length > 0 ? parsedSets : [lineNoCommentTrim],
        ...(comment ? { comment } : {}),
      });
    }
  }

  return sessions;
}

function serializeStructureToText(sessions, overrides = []) {
  const body = sessions.map(sess => {
    let sStr = (sess.title || '').startsWith('#') ? sess.title : `# ${sess.title || ''}`;
    const validDates = Array.isArray(sess.dates)
      ? sess.dates.map(d => (d || '').trim()).filter(Boolean)
      : [];
    if (validDates.length > 0) {
      sStr += `\nDates:\n${validDates.join('\n')}`;
    }
    const exStrs = sess.exercises.map(ex => {
      let header = ex.name;
      const hasMetaAfterRest = Boolean(ex.tempo || ex.note);
      if (ex.rest) header += ` | ${ex.rest}`;
      else if (hasMetaAfterRest) header += ' |';
      if (ex.tempo) header += ` | ${ex.tempo}`;
      if (ex.note) header += ` | ${ex.note}`;
      const weeksStr = ex.weeks.map(wk => {
        if (wk.skipped) {
          return wk.comment ? `skip ${wk.comment}` : 'skip';
        }
        const setsPart = wk.sets.map(s => (s || '').trim()).filter(Boolean).join(', ');
        if (!setsPart) return '';
        return wk.comment ? `${setsPart} ${wk.comment}` : setsPart;
      }).filter(w => w.length > 0).join('\n');
      return weeksStr ? `${header}\n${weeksStr}` : header;
    });
    return [sStr, ...exStrs].join('\n\n');
  }).join('\n\n');
  if (overrides.length === 0) return body;
  return body ? `${overrides.join('\n')}\n\n${body}` : overrides.join('\n');
}

function parseSetDisplayValues(stVal) {
  let rpeVal = '';
  let mainStr = (stVal || '').trim();
  // Only split trailing @RPE when there is a single '@' and no dropset '/' after it
  const firstAt = mainStr.indexOf('@');
  const lastAt = mainStr.lastIndexOf('@');
  if (firstAt !== -1 && firstAt === lastAt && !mainStr.substring(firstAt + 1).includes('/')) {
    rpeVal = mainStr.substring(firstAt + 1).trim();
    mainStr = mainStr.substring(0, firstAt).trim();
  }
  const lastDots = mainStr.lastIndexOf('..');
  if (lastDots === -1) {
    return { loadVal: '', repsVal: mainStr, rpeVal };
  }
  const loadVal = mainStr.slice(0, lastDots).trim();
  const repsVal = mainStr.slice(lastDots + 2).trim();
  return { loadVal, repsVal, rpeVal };
}

const dashboardCardStyle = {
  background: 'var(--bg-secondary)',
  border: '1px solid var(--border-color)',
  borderRadius: 'var(--card-radius)',
  boxShadow: 'var(--card-shadow)',
};

const bareInputStyle = {
  background: 'transparent',
  border: 'none',
  outline: 'none',
  appearance: 'none',
  WebkitAppearance: 'none',
};

const iconButtonStyle = (size) => ({
  background: 'transparent',
  border: 'none',
  cursor: 'pointer',
  width: `${size}px`,
  height: `${size}px`,
  borderRadius: 'var(--button-radius)',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  flexShrink: 0,
  padding: 0,
});

const metaCellStyle = {
  height: '32px',
  display: 'flex',
  alignItems: 'center',
  gap: '5px',
  background: 'var(--bg-primary)',
  border: '1px solid var(--border-color)',
  borderRadius: 'var(--button-radius)',
  padding: '0 10px',
  minWidth: 0,
  boxSizing: 'border-box',
};

const metaLabelStyle = {
  fontSize: '0.6rem',
  fontWeight: 700,
  textTransform: 'uppercase',
  letterSpacing: '0.04em',
  color: 'var(--text-muted)',
  flexShrink: 0,
};

const metaInputStyle = {
  ...bareInputStyle,
  fontFamily: 'var(--font-sans)',
  fontSize: '0.78rem',
  fontWeight: 500,
  color: 'var(--text-primary)',
  width: '100%',
  minWidth: 0,
};

const setWellStyle = {
  height: '30px',
  display: 'flex',
  alignItems: 'center',
  background: 'var(--bg-secondary)',
  border: '1px solid var(--border-color)',
  borderRadius: 'var(--button-radius)',
  padding: '0 10px',
  minWidth: 0,
  boxSizing: 'border-box',
};

const setInputStyle = {
  ...bareInputStyle,
  fontFamily: 'var(--font-sans)',
  fontVariantNumeric: 'tabular-nums',
  fontSize: '0.8rem',
  fontWeight: 600,
  color: 'var(--text-primary)',
  width: '100%',
  minWidth: 0,
};

const sessionPillBtnStyle = {
  ...dashboardCardStyle,
  height: '30px',
  padding: '0 12px',
  borderRadius: 'var(--button-radius)',
  color: 'var(--text-secondary)',
  fontFamily: 'var(--font-sans)',
  fontSize: '0.74rem',
  fontWeight: 600,
  display: 'inline-flex',
  alignItems: 'center',
  gap: '4px',
  cursor: 'pointer',
  whiteSpace: 'nowrap',
  appearance: 'none',
  WebkitAppearance: 'none',
};

const EasyExerciseCard = memo(function EasyExerciseCard({
  ex,
  sIdx,
  eIdx,
  muscle,
  sessionDates,
  updateExercise,
  insertExerciseAtIndex,
  deleteExercise,
  addWeek,
  addSkippedWeek,
  deleteWeek,
  addSetToWeek,
  deleteSetFromWeek,
  updateSetLoadRepsRpe,
}) {
  const weekNumbers = useMemo(
    () => getExerciseWeekNumbers(ex.weeks, sessionDates),
    [ex.weeks, sessionDates]
  );
  const [angleDraftState, setAngleDraftState] = useState(null);
  const smAngle = useMemo(() => parseSmBenchAngle(ex.name), [ex.name]);
  const angleDraft = (angleDraftState && angleDraftState.forAngle === smAngle)
    ? angleDraftState.text
    : null;
  const setAngleDraft = (text) => {
    setAngleDraftState(text === null ? null : { forAngle: smAngle, text });
  };

  const applySmAngle = (rawAngle) => {
    const nextAngle = normalizeBenchAngle(rawAngle, smAngle ?? 0);
    updateExercise(sIdx, eIdx, { name: formatSmBenchName(nextAngle) });
  };

  const metaFields = [
    { key: 'rest', label: 'REST', value: ex.rest, placeholder: "2'" },
    { key: 'tempo', label: 'TEMPO', value: ex.tempo || '', placeholder: '1-0-2-0' },
    { key: 'note', label: 'NOTE', value: ex.note || '', placeholder: 'Notes...' },
  ];

  return (
    <div
      className="easy-exercise-card"
      style={{
        ...dashboardCardStyle,
        padding: '12px 14px',
        display: 'flex',
        flexDirection: 'column',
        gap: '10px',
      }}
    >
      {/* Header Row */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '8px' }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          {muscle && (
            <div
              style={{
                fontSize: '0.65rem',
                fontWeight: 600,
                textTransform: 'uppercase',
                letterSpacing: '0.05em',
                color: 'var(--accent-primary)',
                marginBottom: '2px',
              }}
            >
              {muscle}
            </div>
          )}
          <input
            value={ex.name}
            onChange={(e) => updateExercise(sIdx, eIdx, { name: e.target.value })}
            list="easy-exercises-db-list"
            placeholder="Exercise Name"
            style={{
              ...bareInputStyle,
              fontFamily: 'var(--font-display)',
              fontSize: '1.02rem',
              fontWeight: 700,
              color: 'var(--text-primary)',
              width: '100%',
            }}
          />
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '2px', flexShrink: 0 }}>
          <button
            type="button"
            onClick={() => insertExerciseAtIndex(sIdx, eIdx + 1)}
            title="Insert Exercise Below"
            style={{ ...iconButtonStyle(28), color: 'var(--text-muted)' }}
          >
            <Plus size={15} />
          </button>
          <button
            type="button"
            onClick={() => deleteExercise(sIdx, eIdx)}
            title="Delete Exercise"
            style={{ ...iconButtonStyle(28), color: 'rgba(239, 68, 68, 0.7)' }}
          >
            <Trash2 size={15} />
          </button>
        </div>
      </div>

      {/* Bench Angle Control for SM Bench exercises */}
      {smAngle !== null && (
        <div
          style={{
            background: 'var(--bg-primary)',
            border: '1px solid var(--border-color)',
            borderRadius: 'var(--card-radius)',
            padding: '7px 9px',
            display: 'flex',
            flexDirection: 'column',
            gap: '6px',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '6px', minWidth: 0 }}>
              <span style={metaLabelStyle}>ANGLE</span>
              <span
                style={{
                  fontSize: '0.64rem',
                  fontWeight: 600,
                  color: 'var(--accent-primary)',
                  background: 'var(--accent-primary-subtle)',
                  border: '1px solid var(--accent-primary-glow)',
                  padding: '1px 7px',
                  borderRadius: 'var(--button-radius)',
                  whiteSpace: 'nowrap',
                }}
              >
                {getBenchAngleZoneLabel(smAngle)}
              </span>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: '4px', flexShrink: 0 }}>
              <button
                type="button"
                aria-label="Decrease bench angle"
                disabled={smAngle <= SM_BENCH_MIN_ANGLE}
                onClick={() => {
                  setAngleDraft(null);
                  applySmAngle(smAngle - 1);
                }}
                style={{
                  ...iconButtonStyle(24),
                  background: 'var(--bg-secondary)',
                  border: '1px solid var(--border-color)',
                  color: 'var(--text-primary)',
                  opacity: smAngle <= SM_BENCH_MIN_ANGLE ? 0.35 : 1,
                }}
              >
                <Minus size={12} />
              </button>
              <div style={{ ...setWellStyle, height: '24px', width: '58px', padding: '0 6px' }}>
                <input
                  type="number"
                  aria-label="Bench incline angle"
                  min={SM_BENCH_MIN_ANGLE}
                  max={SM_BENCH_MAX_ANGLE}
                  step="1"
                  value={angleDraft !== null ? angleDraft : smAngle}
                  onChange={(e) => {
                    const raw = e.target.value;
                    if (/^-?\d+$/.test(raw.trim())) {
                      const parsed = parseInt(raw.trim(), 10);
                      if (parsed >= SM_BENCH_MIN_ANGLE && parsed <= SM_BENCH_MAX_ANGLE) {
                        setAngleDraft(null);
                        applySmAngle(parsed);
                        return;
                      }
                    }
                    setAngleDraft(raw);
                  }}
                  onBlur={() => {
                    if (angleDraft !== null && angleDraft.trim() !== '' && angleDraft.trim() !== '-') {
                      applySmAngle(parseInt(angleDraft.trim(), 10));
                    }
                    setAngleDraft(null);
                  }}
                  style={{ ...setInputStyle, fontSize: '0.75rem', textAlign: 'center' }}
                />
                <span style={{ fontSize: '0.68rem', color: 'var(--text-muted)', flexShrink: 0 }}>°</span>
              </div>
              <button
                type="button"
                aria-label="Increase bench angle"
                disabled={smAngle >= SM_BENCH_MAX_ANGLE}
                onClick={() => {
                  setAngleDraft(null);
                  applySmAngle(smAngle + 1);
                }}
                style={{
                  ...iconButtonStyle(24),
                  background: 'var(--bg-secondary)',
                  border: '1px solid var(--border-color)',
                  color: 'var(--text-primary)',
                  opacity: smAngle >= SM_BENCH_MAX_ANGLE ? 0.35 : 1,
                }}
              >
                <Plus size={12} />
              </button>
            </div>
          </div>

          <input
            type="range"
            aria-label="Bench incline angle slider"
            min={SM_BENCH_MIN_ANGLE}
            max={SM_BENCH_MAX_ANGLE}
            step="1"
            value={smAngle}
            onChange={(e) => {
              setAngleDraft(null);
              applySmAngle(parseInt(e.target.value, 10));
            }}
            style={{ width: '100%', accentColor: 'var(--accent-primary)', cursor: 'pointer', margin: 0 }}
          />
        </div>
      )}

      {/* Compact Single-Row Metadata Strip (Rest, Tempo, Notes) */}
      <div style={{ display: 'grid', gridTemplateColumns: '82px 104px minmax(0, 1fr)', gap: '6px' }}>
        {metaFields.map(({ key, label, value, placeholder }) => (
          <div key={key} style={metaCellStyle}>
            <span style={metaLabelStyle}>{label}</span>
            <input
              value={value}
              onChange={(e) => updateExercise(sIdx, eIdx, { [key]: e.target.value })}
              placeholder={placeholder}
              style={metaInputStyle}
            />
          </div>
        ))}
      </div>

      {/* Weeks & Sets */}
      {ex.weeks.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
          {ex.weeks.map((wk, wIdx) => (
            <div
              key={wIdx}
              style={{
                background: 'var(--bg-primary)',
                border: '1px solid var(--border-color)',
                borderRadius: 'var(--card-radius)',
                padding: '10px',
                display: 'flex',
                flexDirection: 'column',
                gap: '6px',
              }}
            >
              {/* Week Header */}
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  borderBottom: wk.skipped ? 'none' : '1px solid rgba(255,255,255,0.06)',
                  paddingBottom: wk.skipped ? '0px' : '6px',
                }}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: '8px', minWidth: 0 }}>
                  <span
                    style={{
                      fontSize: '0.68rem',
                      fontWeight: 700,
                      letterSpacing: '0.04em',
                      color: 'var(--accent-secondary)',
                      flexShrink: 0,
                    }}
                  >
                    m{weekNumbers[wIdx] ?? (wIdx + 1)}
                  </span>
                  {wk.skipped && (
                    <span
                      style={{
                        fontSize: '0.66rem',
                        fontWeight: 600,
                        fontStyle: 'italic',
                        color: 'var(--text-muted)',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      Skipped{wk.comment ? ` ${wk.comment}` : ''}
                    </span>
                  )}
                </span>
                <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                  {!wk.skipped && (
                    <button
                      type="button"
                      onClick={() => addSetToWeek(sIdx, eIdx, wIdx)}
                      title="Add Set"
                      style={{
                        height: '22px',
                        padding: '0 8px',
                        borderRadius: 'var(--button-radius)',
                        background: 'var(--bg-secondary)',
                        border: '1px solid var(--border-color)',
                        color: 'var(--text-primary)',
                        fontFamily: 'var(--font-sans)',
                        fontSize: '0.65rem',
                        fontWeight: 600,
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '3px',
                        cursor: 'pointer',
                        whiteSpace: 'nowrap',
                        appearance: 'none',
                        WebkitAppearance: 'none',
                      }}
                    >
                      <Plus size={11} /> Set
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => deleteWeek(sIdx, eIdx, wIdx)}
                    title="Delete Microcycle"
                    style={{ ...iconButtonStyle(22), color: 'rgba(239, 68, 68, 0.7)' }}
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
              </div>

              {/* Set Rows */}
              {!wk.skipped && wk.sets.map((stVal, stIdx) => {
                const { loadVal, repsVal, rpeVal } = parseSetDisplayValues(stVal);

                return (
                  <div
                    key={stIdx}
                    style={{
                      display: 'grid',
                      gridTemplateColumns: '20px minmax(0, 1.1fr) minmax(0, 1fr) minmax(0, 0.85fr) 22px',
                      gap: '6px',
                      alignItems: 'center',
                    }}
                  >
                    <span
                      style={{
                        fontSize: '0.68rem',
                        fontWeight: 600,
                        color: 'var(--text-muted)',
                        fontVariantNumeric: 'tabular-nums',
                        textAlign: 'center',
                      }}
                    >
                      {stIdx + 1}
                    </span>

                    <div style={setWellStyle}>
                      <input
                        value={loadVal}
                        onChange={(e) => updateSetLoadRepsRpe(sIdx, eIdx, wIdx, stIdx, e.target.value, repsVal, rpeVal)}
                        placeholder="0"
                        style={{ ...setInputStyle, textAlign: 'right' }}
                      />
                      <span style={{ fontSize: '0.64rem', color: 'var(--text-muted)', marginLeft: '3px', flexShrink: 0 }}>
                        kg
                      </span>
                    </div>

                    <div style={setWellStyle}>
                      <input
                        value={repsVal}
                        onChange={(e) => updateSetLoadRepsRpe(sIdx, eIdx, wIdx, stIdx, loadVal, e.target.value, rpeVal)}
                        placeholder="reps"
                        style={{ ...setInputStyle, textAlign: 'center' }}
                      />
                    </div>

                    <div style={{ ...setWellStyle, padding: '0 6px' }}>
                      <span style={{ fontSize: '0.68rem', color: 'var(--accent-secondary)', fontWeight: 700, flexShrink: 0 }}>
                        @
                      </span>
                      <input
                        value={rpeVal}
                        onChange={(e) => updateSetLoadRepsRpe(sIdx, eIdx, wIdx, stIdx, loadVal, repsVal, e.target.value)}
                        list="rpe-suggestions-list"
                        placeholder="RPE"
                        style={{ ...setInputStyle, textAlign: 'center' }}
                      />
                    </div>

                    <button
                      type="button"
                      onClick={() => deleteSetFromWeek(sIdx, eIdx, wIdx, stIdx)}
                      title="Delete Set"
                      style={{ ...iconButtonStyle(22), color: 'var(--text-muted)' }}
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      )}

      {/* Exercise Footer: + Add Microcycle / + Skip */}
      <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
        <button
          type="button"
          onClick={() => addWeek(sIdx, eIdx)}
          title="Add Microcycle"
          style={{
            height: '28px',
            borderRadius: 'var(--button-radius)',
            background: 'var(--bg-primary)',
            border: '1px solid var(--border-color)',
            color: 'var(--text-secondary)',
            fontFamily: 'var(--font-sans)',
            fontSize: '0.72rem',
            fontWeight: 600,
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: '4px',
            padding: '0 10px',
            cursor: 'pointer',
            appearance: 'none',
            WebkitAppearance: 'none',
          }}
        >
          <Plus size={13} /> Add Microcycle
        </button>
        <button
          type="button"
          onClick={() => addSkippedWeek(sIdx, eIdx)}
          title="Add Skipped Microcycle"
          style={{
            height: '28px',
            borderRadius: 'var(--button-radius)',
            background: 'var(--bg-primary)',
            border: '1px solid var(--border-color)',
            color: 'var(--text-muted)',
            fontFamily: 'var(--font-sans)',
            fontSize: '0.72rem',
            fontWeight: 600,
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: '4px',
            padding: '0 10px',
            cursor: 'pointer',
            appearance: 'none',
            WebkitAppearance: 'none',
          }}
        >
          <Minus size={12} /> Skip
        </button>
      </div>
    </div>
  );
});

const EasySessionGroup = memo(function EasySessionGroup({
  sess,
  sIdx,
  isCollapsed,
  onToggleCollapse,
  muscleMap,
  updateSessionTitle,
  addSessionDate,
  addSessionSkip,
  updateSessionDate,
  deleteSessionDate,
  deleteSession,
  insertExerciseAtIndex,
  insertSessionAtIndex,
  updateExercise,
  deleteExercise,
  addWeek,
  addSkippedWeek,
  deleteWeek,
  addSetToWeek,
  deleteSetFromWeek,
  updateSetLoadRepsRpe,
}) {
  return (
    <div
      className="easy-session-group"
      style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}
    >
      {/* Session Header Bar */}
      <div
        style={{
          ...dashboardCardStyle,
          padding: '10px 14px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '10px',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flex: 1, minWidth: 0 }}>
          <button
            type="button"
            onClick={() => onToggleCollapse(sIdx)}
            aria-label={isCollapsed ? 'Expand session' : 'Collapse session'}
            aria-expanded={!isCollapsed}
            style={{ ...iconButtonStyle(26), flexShrink: 0 }}
          >
            {isCollapsed ? <ChevronRight size={16} /> : <ChevronDown size={16} />}
          </button>
          <span
            style={{
              fontSize: '0.68rem',
              fontWeight: 700,
              letterSpacing: '0.06em',
              color: 'var(--accent-primary)',
              background: 'var(--accent-primary-subtle)',
              border: '1px solid var(--accent-primary-glow)',
              padding: '3px 8px',
              borderRadius: 'var(--button-radius)',
              flexShrink: 0,
            }}
          >
            SESSION
          </span>
          <input
            value={(sess.title || '').replace(/^#+\s*/, '')}
            onChange={(e) => {
              const val = e.target.value;
              const existingHashes = (sess.title || '').match(/^(#+)/)?.[1] || '#';
              const formatted = val.trim() ? (val.startsWith('#') ? val : `${existingHashes} ${val}`) : `${existingHashes} `;
              updateSessionTitle(sIdx, formatted);
            }}
            style={{
              ...bareInputStyle,
              fontFamily: 'var(--font-display)',
              fontSize: '1.05rem',
              fontWeight: 700,
              color: 'var(--text-primary)',
              minWidth: 0,
              flex: 1,
            }}
            placeholder="1"
          />
          <span
            style={{
              fontSize: '0.72rem',
              color: 'var(--text-muted)',
              fontWeight: 500,
              flexShrink: 0,
              fontVariantNumeric: 'tabular-nums',
            }}
          >
            {sess.exercises.length} {sess.exercises.length === 1 ? 'ex' : 'exs'}
          </span>
        </div>

        <button
          type="button"
          onClick={() => addSessionDate(sIdx)}
          title="Add Session Date"
          style={{
            ...sessionPillBtnStyle,
            height: '26px',
            padding: '0 9px',
            fontSize: '0.68rem',
            background: 'var(--bg-primary)',
            boxShadow: 'none',
          }}
        >
          <Calendar size={12} /> + Date
        </button>

        <button
          type="button"
          onClick={() => deleteSession(sIdx)}
          title="Delete Session"
          style={{ ...iconButtonStyle(28), color: 'rgba(239, 68, 68, 0.7)' }}
        >
          <Trash2 size={15} />
        </button>
      </div>

      {/* Session Dates Bar & Exercises (mounted only when expanded) */}
      {!isCollapsed && (
      <>
      {Array.isArray(sess.dates) && sess.dates.length > 0 && (
        <div
          style={{
            ...dashboardCardStyle,
            padding: '10px 12px',
            display: 'flex',
            flexDirection: 'column',
            gap: '8px',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
            <span style={{ ...metaLabelStyle, display: 'inline-flex', alignItems: 'center', gap: '5px' }}>
              <Calendar size={11} /> Dates (DD-MM-YYYY or skip)
            </span>
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: '8px' }}>
              <button
                type="button"
                onClick={() => addSessionSkip(sIdx)}
                title="Mark a skipped microcycle for this entire session"
                style={{
                  ...sessionPillBtnStyle,
                  height: '22px',
                  padding: '0 8px',
                  fontSize: '0.64rem',
                  color: 'var(--text-muted)',
                  background: 'var(--bg-primary)',
                  boxShadow: 'none',
                }}
              >
                + Skip
              </button>
              <span style={{ fontSize: '0.66rem', color: 'var(--text-muted)', fontVariantNumeric: 'tabular-nums' }}>
                {sess.dates.length} {sess.dates.length === 1 ? 'cycle' : 'cycles'}
              </span>
            </div>
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
            {sess.dates.map((dateVal, dIdx) => (
              <div
                key={dIdx}
                style={{
                  ...metaCellStyle,
                  height: '30px',
                  padding: '0 6px 0 8px',
                  gap: '5px',
                  flex: '0 1 148px',
                }}
              >
                <span style={{ ...metaLabelStyle, textTransform: 'none', color: 'var(--accent-primary)' }}>m{dIdx + 1}</span>
                <input
                  value={dateVal}
                  onChange={(e) => updateSessionDate(sIdx, dIdx, e.target.value)}
                  placeholder="DD-MM-YYYY"
                  style={{
                    ...metaInputStyle,
                    fontSize: '0.75rem',
                    fontVariantNumeric: 'tabular-nums',
                  }}
                />
                <button
                  type="button"
                  onClick={() => deleteSessionDate(sIdx, dIdx)}
                  title={`Remove m${dIdx + 1} date`}
                  style={{ ...iconButtonStyle(20), color: 'rgba(239, 68, 68, 0.65)' }}
                >
                  <Trash2 size={12} />
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Exercise Cards */}
      {sess.exercises.map((ex, eIdx) => {
        let muscle = ex.name ? (muscleMap.get(ex.name.toLowerCase()) || null) : null;
        if (!muscle && ex.name) {
          const parsedAngle = parseSmBenchAngle(ex.name);
          if (parsedAngle !== null) {
            const evaluated = evaluateSmBenchFunctional(parsedAngle);
            const topSub = Object.keys(evaluated.muscles_distr)[0];
            if (topSub) muscle = MUSCLES[topSub] || topSub;
          }
        }
        return (
          <EasyExerciseCard
            key={eIdx}
            ex={ex}
            sIdx={sIdx}
            eIdx={eIdx}
            muscle={muscle}
            sessionDates={sess.dates}
            updateExercise={updateExercise}
            insertExerciseAtIndex={insertExerciseAtIndex}
            deleteExercise={deleteExercise}
            addWeek={addWeek}
            addSkippedWeek={addSkippedWeek}
            deleteWeek={deleteWeek}
            addSetToWeek={addSetToWeek}
            deleteSetFromWeek={deleteSetFromWeek}
            updateSetLoadRepsRpe={updateSetLoadRepsRpe}
          />
        );
      })}

      {/* Session Footer: + Exercise / + Session */}
      <div style={{ display: 'flex', gap: '8px', justifyContent: 'center', paddingTop: '2px' }}>
        <button
          type="button"
          onClick={() => insertExerciseAtIndex(sIdx, sess.exercises.length)}
          title="Add Exercise"
          style={sessionPillBtnStyle}
        >
          <Plus size={13} /> Exercise
        </button>
        <button
          type="button"
          onClick={() => insertSessionAtIndex(sIdx + 1)}
          title="Add Session"
          style={sessionPillBtnStyle}
        >
          <Plus size={13} /> Session
        </button>
      </div>
      </>
      )}
    </div>
  );
});

const EasyEditor = memo(function EasyEditor({ logbookText, onChange, exercisesDb = [] }) {
  const [sessions, setSessions] = useState(() => parseLogbookToStructure(logbookText));
  const [expandedSessions, setExpandedSessions] = useState(() => new Set([0]));
  const sessionsRef = useRef(sessions);
  const lastEmittedTextRef = useRef(logbookText);
  const emitTimerRef = useRef(null);
  const dirtyEmitRef = useRef(false);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const exercisesDbRef = useRef(exercisesDb);
  exercisesDbRef.current = exercisesDb;

  const toggleSessionCollapse = useCallback((sIdx) => {
    setExpandedSessions((prev) => {
      const next = new Set(prev);
      if (next.has(sIdx)) next.delete(sIdx);
      else next.add(sIdx);
      return next;
    });
  }, []);

  const flushPendingEmit = useCallback(() => {
    if (emitTimerRef.current) {
      clearTimeout(emitTimerRef.current);
      emitTimerRef.current = null;
    }
    if (dirtyEmitRef.current) {
      dirtyEmitRef.current = false;
      const newText = serializeStructureToText(sessionsRef.current, overrideLinesRef.current);
      lastEmittedTextRef.current = newText;
      onChangeRef.current(newText);
    }
  }, []);

  useEffect(() => flushPendingEmit, [flushPendingEmit]);

  useEffect(() => {
    if (dirtyEmitRef.current) return;
    if (
      logbookText === lastEmittedTextRef.current ||
      logbookText === formatLogbookSpaces(lastEmittedTextRef.current)
    ) {
      return;
    }
    lastEmittedTextRef.current = logbookText;
    const parsed = parseLogbookToStructure(logbookText);
    sessionsRef.current = parsed;
    setSessions(parsed);
    setExpandedSessions(new Set([0]));
  }, [logbookText]);

  const overrideLines = useMemo(() => {
    if (!logbookText || !logbookText.toLowerCase().includes('override:')) return [];
    return logbookText
      .split('\n')
      .map(l => l.trim())
      .filter(l => l.toLowerCase().startsWith('override:'));
  }, [logbookText]);
  const overrideLinesRef = useRef(overrideLines);
  overrideLinesRef.current = overrideLines;

  const commitSessions = useCallback((updater) => {
    const prev = sessionsRef.current;
    const next = typeof updater === 'function' ? updater(prev) : updater;
    if (next === prev) return;
    sessionsRef.current = next;
    setSessions(next);
    dirtyEmitRef.current = true;
    if (emitTimerRef.current) clearTimeout(emitTimerRef.current);
    emitTimerRef.current = setTimeout(() => {
      emitTimerRef.current = null;
      if (!dirtyEmitRef.current) return;
      dirtyEmitRef.current = false;
      const newText = serializeStructureToText(sessionsRef.current, overrideLinesRef.current);
      lastEmittedTextRef.current = newText;
      onChangeRef.current(newText);
    }, 150);
  }, []);

  const updateSessionTitle = useCallback((sIdx, newTitle) => {
    commitSessions(prev => prev.map((s, idx) => idx === sIdx ? { ...s, title: newTitle } : s));
  }, [commitSessions]);

  const insertSessionAtIndex = useCallback((targetIndex) => {
    commitSessions(prev => {
      let maxNum = 0;
      for (const s of prev) {
        const m = (s.title || '').match(/\d+/);
        if (m) {
          const n = parseInt(m[0], 10);
          if (n > maxNum) maxNum = n;
        }
      }
      const nextNum = Math.max(prev.length + 1, maxNum + 1);
      const newSess = { title: `# ${nextNum}`, dates: [], exercises: [] };
      const newSessions = [...prev];
      newSessions.splice(targetIndex, 0, newSess);
      return newSessions;
    });
    setExpandedSessions(prev => {
      const next = new Set();
      for (const idx of prev) next.add(idx >= targetIndex ? idx + 1 : idx);
      next.add(targetIndex);
      return next;
    });
  }, [commitSessions]);

  const addSession = useCallback(() => {
    commitSessions(prev => {
      let maxNum = 0;
      for (const s of prev) {
        const m = (s.title || '').match(/\d+/);
        if (m) {
          const n = parseInt(m[0], 10);
          if (n > maxNum) maxNum = n;
        }
      }
      const nextNum = Math.max(prev.length + 1, maxNum + 1);
      return [...prev, { title: `# ${nextNum}`, dates: [], exercises: [] }];
    });
  }, [commitSessions]);

  const addSessionDate = useCallback((sIdx) => {
    commitSessions(prev => prev.map((s, idx) =>
      idx === sIdx ? { ...s, dates: [...(s.dates || []), formatTodayDDMMYYYY()] } : s
    ));
  }, [commitSessions]);

  const addSessionSkip = useCallback((sIdx) => {
    commitSessions(prev => prev.map((s, idx) =>
      idx === sIdx ? { ...s, dates: [...(s.dates || []), 'skip'] } : s
    ));
  }, [commitSessions]);

  const updateSessionDate = useCallback((sIdx, dIdx, newVal) => {
    commitSessions(prev => prev.map((s, idx) => {
      if (idx !== sIdx) return s;
      const nextDates = [...(s.dates || [])];
      nextDates[dIdx] = newVal;
      return { ...s, dates: nextDates };
    }));
  }, [commitSessions]);

  const deleteSessionDate = useCallback((sIdx, dIdx) => {
    commitSessions(prev => prev.map((s, idx) =>
      idx === sIdx ? { ...s, dates: (s.dates || []).filter((_, i) => i !== dIdx) } : s
    ));
  }, [commitSessions]);

  const deleteSession = useCallback((sIdx) => {
    const sTitle = sessionsRef.current[sIdx]?.title || 'this session';
    if (!window.confirm(`Are you sure you want to delete "${sTitle}"?`)) return;
    commitSessions(prev => prev.filter((_, idx) => idx !== sIdx));
  }, [commitSessions]);

  const insertExerciseAtIndex = useCallback((sIdx, targetIndex) => {
    const db = exercisesDbRef.current;
    const defaultName = db.length > 0 ? db[0].name : 'Exercise';
    const newEx = {
      name: defaultName,
      rest: "2'",
      tempo: '',
      note: '',
      weeks: [{ sets: ['35.. 5', '30.. 7'] }]
    };
    commitSessions(prev => prev.map((s, idx) => {
      if (idx === sIdx) {
        const newExs = [...s.exercises];
        newExs.splice(targetIndex, 0, newEx);
        return { ...s, exercises: newExs };
      }
      return s;
    }));
  }, [commitSessions]);

  const updateExercise = useCallback((sIdx, eIdx, fields) => {
    commitSessions(prev => prev.map((s, idx) => {
      if (idx === sIdx) {
        const updatedExs = s.exercises.map((ex, exIdx) => exIdx === eIdx ? { ...ex, ...fields } : ex);
        return { ...s, exercises: updatedExs };
      }
      return s;
    }));
  }, [commitSessions]);

  const deleteExercise = useCallback((sIdx, eIdx) => {
    const exName = sessionsRef.current[sIdx]?.exercises[eIdx]?.name || 'this exercise';
    if (!window.confirm(`Are you sure you want to delete "${exName}"?`)) return;
    commitSessions(prev => prev.map((s, idx) =>
      idx === sIdx ? { ...s, exercises: s.exercises.filter((_, exIdx) => exIdx !== eIdx) } : s
    ));
  }, [commitSessions]);

  const addWeek = useCallback((sIdx, eIdx) => {
    commitSessions(prev => prev.map((s, idx) => {
      if (idx === sIdx) {
        const updatedExs = s.exercises.map((ex, exIdx) => {
          if (exIdx === eIdx) {
            let lastNonSkipped = null;
            for (let i = ex.weeks.length - 1; i >= 0; i--) {
              if (!ex.weeks[i].skipped && ex.weeks[i].sets.length > 0) {
                lastNonSkipped = ex.weeks[i];
                break;
              }
            }
            const lastWeekSets = lastNonSkipped ? [...lastNonSkipped.sets] : ['35.. 5'];
            return { ...ex, weeks: [...ex.weeks, { sets: lastWeekSets }] };
          }
          return ex;
        });
        return { ...s, exercises: updatedExs };
      }
      return s;
    }));
  }, [commitSessions]);

  const addSkippedWeek = useCallback((sIdx, eIdx) => {
    commitSessions(prev => prev.map((s, idx) => {
      if (idx === sIdx) {
        const updatedExs = s.exercises.map((ex, exIdx) => {
          if (exIdx === eIdx) {
            return { ...ex, weeks: [...ex.weeks, { skipped: true, sets: [] }] };
          }
          return ex;
        });
        return { ...s, exercises: updatedExs };
      }
      return s;
    }));
  }, [commitSessions]);

  const deleteWeek = useCallback((sIdx, eIdx, wIdx) => {
    if (!window.confirm(`Are you sure you want to delete m${wIdx + 1}?`)) return;
    commitSessions(prev => prev.map((s, idx) => {
      if (idx === sIdx) {
        const updatedExs = s.exercises.map((ex, exIdx) => {
          if (exIdx === eIdx) {
            return { ...ex, weeks: ex.weeks.filter((_, wkIdx) => wkIdx !== wIdx) };
          }
          return ex;
        });
        return { ...s, exercises: updatedExs };
      }
      return s;
    }));
  }, [commitSessions]);

  const addSetToWeek = useCallback((sIdx, eIdx, wIdx) => {
    commitSessions(prev => prev.map((s, idx) => {
      if (idx === sIdx) {
        const updatedExs = s.exercises.map((ex, exIdx) => {
          if (exIdx === eIdx) {
            const updatedWeeks = ex.weeks.map((wk, wkIdx) => {
              if (wkIdx === wIdx) {
                const lastSetVal = wk.sets.length > 0 ? wk.sets[wk.sets.length - 1] : '35.. 5';
                return { ...wk, sets: [...wk.sets, lastSetVal] };
              }
              return wk;
            });
            return { ...ex, weeks: updatedWeeks };
          }
          return ex;
        });
        return { ...s, exercises: updatedExs };
      }
      return s;
    }));
  }, [commitSessions]);

  const updateSetLoadRepsRpe = useCallback((sIdx, eIdx, wIdx, stIdx, newLoad, newReps, newRpe) => {
    const l = (newLoad || '').replace(/,/g, '').trim();
    const r = (newReps || '').replace(/,/g, '').trim();
    const rp = (newRpe || '').replace(/,/g, '').trim();
    let newVal = '';
    if (l || r || rp) {
      newVal = l ? (r ? `${l}.. ${r}` : `${l}..`) : r;
      if (rp && !r.includes('@')) {
        newVal += `@${rp}`;
      }
    }
    commitSessions(prev => prev.map((s, idx) => {
      if (idx === sIdx) {
        const updatedExs = s.exercises.map((ex, exIdx) => {
          if (exIdx === eIdx) {
            const updatedWeeks = ex.weeks.map((wk, wkIdx) => {
              if (wkIdx === wIdx) {
                const newSets = wk.sets.map((val, i) => i === stIdx ? newVal : val);
                return { ...wk, sets: newSets };
              }
              return wk;
            });
            return { ...ex, weeks: updatedWeeks };
          }
          return ex;
        });
        return { ...s, exercises: updatedExs };
      }
      return s;
    }));
  }, [commitSessions]);

  const deleteSetFromWeek = useCallback((sIdx, eIdx, wIdx, stIdx) => {
    if (!window.confirm(`Are you sure you want to delete Set ${stIdx + 1}?`)) return;
    commitSessions(prev => prev.map((s, idx) => {
      if (idx === sIdx) {
        const updatedExs = s.exercises.map((ex, exIdx) => {
          if (exIdx === eIdx) {
            const updatedWeeks = ex.weeks.map((wk, wkIdx) => {
              if (wkIdx === wIdx) {
                return { ...wk, sets: wk.sets.filter((_, i) => i !== stIdx) };
              }
              return wk;
            });
            return { ...ex, weeks: updatedWeeks };
          }
          return ex;
        });
        return { ...s, exercises: updatedExs };
      }
      return s;
    }));
  }, [commitSessions]);

  const muscleMap = useMemo(() => {
    const map = new Map();
    if (!exercisesDb) return map;
    for (const ex of exercisesDb) {
      if (ex.muscles_distr) {
        const sortedEntries = Object.entries(ex.muscles_distr).sort(([, a], [, b]) => {
          const magA = typeof a === 'number' ? a : (a?.magnitude || 0);
          const magB = typeof b === 'number' ? b : (b?.magnitude || 0);
          return magB - magA;
        });
        if (sortedEntries.length > 0) {
          const primaryKey = sortedEntries[0][0];
          map.set(ex.name.toLowerCase(), MUSCLES[primaryKey] || primaryKey);
        }
      }
    }
    return map;
  }, [exercisesDb]);

  return (
    <div
      className="easy-editor-container"
      style={{
        background: 'var(--bg-primary)',
        height: '100%',
        overflowY: 'auto',
        padding: '80px 8px 110px 8px',
        display: 'flex',
        flexDirection: 'column',
        gap: '18px',
        boxSizing: 'border-box',
        fontFamily: 'var(--font-sans)',
      }}
    >
      <datalist id="easy-exercises-db-list">
        {exercisesDb.map(ex => (
          <option key={ex.name} value={ex.name} />
        ))}
      </datalist>
      <datalist id="rpe-suggestions-list">
        <option value="6" />
        <option value="6.5" />
        <option value="7" />
        <option value="7.5" />
        <option value="8" />
        <option value="8.5" />
        <option value="9" />
        <option value="9.5" />
        <option value="10" />
      </datalist>

      {sessions.length === 0 && (
        <div
          style={{
            ...dashboardCardStyle,
            padding: '28px 16px',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: '16px',
            textAlign: 'center',
          }}
        >
          <p style={{ color: 'var(--text-secondary)', fontSize: '0.9rem', margin: 0 }}>
            No sessions found in logbook.
          </p>
          <button
            type="button"
            onClick={addSession}
            style={{
              background: 'var(--accent-primary)',
              color: 'var(--accent-primary-contrast, var(--white))',
              border: 'none',
              padding: '10px 18px',
              borderRadius: 'var(--button-radius)',
              fontFamily: 'var(--font-sans)',
              fontSize: '0.85rem',
              fontWeight: 600,
              cursor: 'pointer',
              display: 'inline-flex',
              alignItems: 'center',
              gap: '6px',
            }}
          >
            <Plus size={16} /> Create First Session (# 1)
          </button>
        </div>
      )}

      {sessions.map((sess, sIdx) => (
        <EasySessionGroup
          key={sIdx}
          sess={sess}
          sIdx={sIdx}
          isCollapsed={!expandedSessions.has(sIdx)}
          onToggleCollapse={toggleSessionCollapse}
          muscleMap={muscleMap}
          updateSessionTitle={updateSessionTitle}
          addSessionDate={addSessionDate}
          addSessionSkip={addSessionSkip}
          updateSessionDate={updateSessionDate}
          deleteSessionDate={deleteSessionDate}
          deleteSession={deleteSession}
          insertExerciseAtIndex={insertExerciseAtIndex}
          insertSessionAtIndex={insertSessionAtIndex}
          updateExercise={updateExercise}
          deleteExercise={deleteExercise}
          addWeek={addWeek}
          addSkippedWeek={addSkippedWeek}
          deleteWeek={deleteWeek}
          addSetToWeek={addSetToWeek}
          deleteSetFromWeek={deleteSetFromWeek}
          updateSetLoadRepsRpe={updateSetLoadRepsRpe}
        />
      ))}
    </div>
  );
});

export default EasyEditor;
