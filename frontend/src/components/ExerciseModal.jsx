import { memo, useMemo, useState } from 'react';
import { Trash2, Sliders, Minus, Plus } from 'lucide-react';
import {
  LineChart,
  Line,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
  CartesianGrid,
} from 'recharts';
import { MUSCLES } from '../parser';
import {
  SM_BENCH_ANGLE_MODEL,
  SM_BENCH_DEFAULT_ANGLE,
  SM_BENCH_MAX_ANGLE,
  SM_BENCH_MIN_ANGLE,
  evaluateSmBenchFunctional,
  formatSmBenchName,
  getBenchAngleZoneLabel,
  musclesDistrToFormMuscles,
  normalizeBenchAngle,
} from '../benchAngleModel';
import { solveBezierY, getBezierCurveData } from './helpers';
import BezierEditor from '../BezierEditor';
import { TensionRomSlider } from './FilterControls';

const SM_BENCH_PRESET_ANGLES = [-15, 0, 15, 20, 30, 45, 60, 85];

const createInitialExerciseForm = (ex) => {
  if (!ex) {
    return {
      name: '',
      fatigue: 5.0,
      load_coeff: 0.5,
      load_multiplier: 1.0,
      load_offset: 0.0,
      is_isolation: false,
      angle_model: null,
      bench_angle: SM_BENCH_DEFAULT_ANGLE,
      muscles: []
    };
  }
  return {
    name: ex.name,
    fatigue: ex.fatigue,
    load_coeff: ex.load_coeff,
    load_multiplier: ex.load_multiplier !== undefined ? ex.load_multiplier : 1.0,
    load_offset: ex.load_offset !== undefined ? ex.load_offset : 0.0,
    is_isolation: !!ex.is_isolation,
    angle_model: ex.angle_model || null,
    bench_angle: normalizeBenchAngle(ex.angle ?? ex.default_angle ?? SM_BENCH_DEFAULT_ANGLE),
    muscles: musclesDistrToFormMuscles(ex.muscles_distr)
  };
};

const ExerciseTensionLineChart = memo(({ chartData, muscles, chartColors, isMobile }) => (
  <ResponsiveContainer width="99%" height="100%" minWidth={0} minHeight={0}>
    <LineChart
      data={chartData}
      margin={{ top: 8, right: 8, left: -12, bottom: 0 }}
      style={isMobile ? { pointerEvents: 'none' } : undefined}
    >
      <CartesianGrid stroke="rgba(255,255,255,0.04)" vertical={false} />
      <XAxis
        dataKey="x"
        type="number"
        domain={[0, 1]}
        ticks={[0, 0.25, 0.5, 0.75, 1]}
        axisLine={false}
        tickLine={false}
        tick={{ fill: 'var(--text-muted)', fontSize: 10 }}
        tickFormatter={(val) => `${Math.round(val * 100)}%`}
      />
      <YAxis
        axisLine={false}
        tickLine={false}
        tick={{ fill: 'var(--text-muted)', fontSize: 10 }}
        width={38}
        domain={[0, 1]}
        tickFormatter={(v) => Math.round(v * 100)}
      />
      {!isMobile && (
        <Tooltip
          contentStyle={{
            backgroundColor: 'var(--bg-glass-active)',
            border: '1px solid var(--border-color)',
            borderRadius: 'var(--card-radius)',
            color: 'var(--text-primary)',
          }}
          labelFormatter={(l) => `ROM: ${(l * 100).toFixed(0)}%`}
          formatter={(val, name) => [(val * 100).toFixed(1) + '%', name]}
        />
      )}
      {muscles.map((m, i) => (
        <Line
          key={m.name}
          type="monotone"
          dataKey={m.name}
          name={m.name}
          stroke={chartColors[i % chartColors.length]}
          strokeWidth={2}
          strokeLinecap="round"
          strokeLinejoin="round"
          dot={false}
          activeDot={{ r: 4, strokeWidth: 0 }}
          isAnimationActive={false}
        />
      ))}
    </LineChart>
  </ResponsiveContainer>
));

const ExerciseTensionSection = memo(({ chartData, muscles, chartColors, isMobile }) => {
  const [tensionSliderPos, setTensionSliderPos] = useState(50);

  const muscleMaxY = useMemo(() => (
    muscles.map((m) => {
      let maxY = 0;
      const x0 = m.x0 ?? 0.0, y0 = m.y0 ?? 1.0;
      const x1 = m.x1 ?? 0.33, y1 = m.y1 ?? 1.0;
      const x2 = m.x2 ?? 0.66, y2 = m.y2 ?? 1.0;
      const x3 = m.x3 ?? 1.0, y3 = m.y3 ?? 1.0;
      for (let r = 0; r <= 50; r++) {
        const my = solveBezierY(r / 50, x0, y0, x1, y1, x2, y2, x3, y3);
        if (my > maxY) maxY = my;
      }
      return maxY;
    })
  ), [muscles]);

  return (
    <div style={{
      width: '100%',
      marginBottom: isMobile ? '8px' : '16px',
      background: 'var(--bg-secondary)',
      border: '1px solid var(--border-color)',
      borderRadius: 'var(--card-radius)',
      padding: isMobile ? '12px 12px 10px 12px' : '14px 16px 12px 16px',
      boxShadow: 'var(--card-shadow)',
    }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
        <span className="chart-title" style={{ fontSize: '0.95rem', fontWeight: 600, color: 'var(--white)' }}>
          Tension Profiles
        </span>
        {isMobile && (
          <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)', fontWeight: 500, fontVariantNumeric: 'tabular-nums' }}>
            ROM <strong style={{ color: 'var(--white)', fontWeight: 600 }}>{tensionSliderPos}%</strong>
          </span>
        )}
      </div>
      <div style={{ position: 'relative', height: isMobile ? '150px' : '170px', width: '100%' }}>
        <ExerciseTensionLineChart
          chartData={chartData}
          muscles={muscles}
          chartColors={chartColors}
          isMobile={isMobile}
        />
        {isMobile && (
          <div
            aria-hidden="true"
            style={{
              position: 'absolute',
              left: '26px',
              right: '8px',
              top: '8px',
              bottom: '30px',
              pointerEvents: 'none',
            }}
          >
            <div
              style={{
                position: 'absolute',
                top: 0,
                bottom: 0,
                left: `${tensionSliderPos}%`,
                borderLeft: '1.5px dashed rgba(255,255,255,0.35)',
              }}
            />
          </div>
        )}
      </div>
      {isMobile ? (
        <div style={{ marginTop: '12px', paddingTop: '12px', borderTop: '1px solid rgba(255,255,255,0.06)', display: 'flex', flexDirection: 'column', gap: '10px' }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: '6px 18px' }}>
            {muscles.map((m, i) => {
              const y = solveBezierY(
                tensionSliderPos / 100,
                m.x0 ?? 0.0, m.y0 ?? 1.0,
                m.x1 ?? 0.33, m.y1 ?? 1.0,
                m.x2 ?? 0.66, m.y2 ?? 1.0,
                m.x3 ?? 1.0, m.y3 ?? 1.0
              );
              const magnitude = parseFloat(m.percentage) / 100.0;
              const maxY = muscleMaxY[i] || 0;
              const normalizedY = maxY > 0 ? (y / maxY) * magnitude : 0;
              const color = chartColors[i % chartColors.length];
              return (
                <div
                  key={m.name}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: '8px',
                    minWidth: 0,
                  }}
                >
                  <span style={{ display: 'flex', alignItems: 'center', gap: '7px', minWidth: 0 }}>
                    <span style={{ width: '7px', height: '7px', borderRadius: '50%', background: color, flexShrink: 0 }} />
                    <span style={{ fontSize: '0.74rem', color: 'var(--text-secondary)', fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {m.name}
                    </span>
                  </span>
                  <span style={{ fontSize: '0.76rem', color: 'var(--white)', fontWeight: 600, fontVariantNumeric: 'tabular-nums', flexShrink: 0 }}>
                    {(normalizedY * 100).toFixed(1)}%
                  </span>
                </div>
              );
            })}
          </div>
          <TensionRomSlider value={tensionSliderPos} onChange={setTensionSliderPos} />
        </div>
      ) : (
        <div style={{ marginTop: '10px', paddingTop: '10px', borderTop: '1px solid rgba(255,255,255,0.06)', display: 'flex', flexWrap: 'wrap', gap: '14px', justifyContent: 'center' }}>
          {muscles.map((m, i) => (
            <span key={m.name} style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '0.74rem', color: 'var(--text-secondary)', fontWeight: 500 }}>
              <span style={{ width: '7px', height: '7px', borderRadius: '50%', background: chartColors[i % chartColors.length] }} />
              {m.name}
            </span>
          ))}
        </div>
      )}
    </div>
  );
});

export const ExerciseModal = ({
  showExerciseModal,
  setShowExerciseModal,
  editingExercise,
  editingOriginalName,
  exercisesDb,
  handleDeleteExercise,
  isMobile,
  currentHasOverride,
  handleRemoveOverride,
  handleSaveExerciseForProgramOnly,
  handleSaveExercise,
  currentProgram,
  chartColors
}) => {
  const [exerciseForm, setExerciseForm] = useState(() => createInitialExerciseForm(editingExercise));
  const [exerciseError, setExerciseError] = useState('');
  const [editingCurveIndex, setEditingCurveIndex] = useState(null);
  const [muscleSearch, setMuscleSearch] = useState('');

  const chartData = useMemo(() => {
    return getBezierCurveData(exerciseForm?.muscles || []);
  }, [exerciseForm.muscles]);

  const [curveSnapshot, setCurveSnapshot] = useState(null);
  const [angleDraftState, setAngleDraftState] = useState(null);

  const buildValidatedExercise = (name) => {
    if (name.includes('|')) {
      setExerciseError('Exercise name cannot contain "|".');
      return null;
    }

    const fatigue = parseFloat(exerciseForm.fatigue);
    const load_coeff = parseFloat(exerciseForm.load_coeff);
    const load_multiplier = parseFloat(exerciseForm.load_multiplier);
    const load_offset = parseFloat(exerciseForm.load_offset);

    if (!Number.isFinite(fatigue) || fatigue < 0 || fatigue > 10) {
      setExerciseError('Fatigue must be a number between 0 and 10.');
      return null;
    }
    if (!Number.isFinite(load_coeff) || load_coeff < 0 || load_coeff > 2) {
      setExerciseError('Load coefficient must be a number between 0 and 2.');
      return null;
    }
    if (!Number.isFinite(load_multiplier) || load_multiplier <= 0) {
      setExerciseError('Load multiplier must be strictly positive.');
      return null;
    }
    if (!Number.isFinite(load_offset)) {
      setExerciseError('Load offset must be a valid number.');
      return null;
    }

    const musclesDistr = {};
    let totalMag = 0.0;
    for (const m of exerciseForm.muscles) {
      const pct = Number(m.percentage);
      if (!Number.isFinite(pct) || pct < 0.0) {
        setExerciseError(`Muscle percentage for ${m.name} must be non-negative.`);
        return null;
      }
      const x0 = m.x0 ?? 0.0;
      const y0 = m.y0 ?? 1.0;
      const x1 = m.x1 ?? 0.33;
      const y1 = m.y1 ?? 1.0;
      const x2 = m.x2 ?? 0.66;
      const y2 = m.y2 ?? 1.0;
      const x3 = m.x3 ?? 1.0;
      const y3 = m.y3 ?? 1.0;
      if (!(0.0 <= x0 && x0 < x1 && x1 < x2 && x2 < x3 && x3 <= 1.0)) {
        setExerciseError(`Invalid ROM progression for ${m.name}: require 0 <= x0 < x1 < x2 < x3 <= 1.`);
        return null;
      }
      if (Math.min(y0, y1, y2, y3) < 0.0) {
        setExerciseError(`Negative tension control point for ${m.name}.`);
        return null;
      }
      const mag = pct / 100.0;
      musclesDistr[m.name] = { x0, y0, x1, y1, x2, y2, x3, y3, magnitude: mag };
      totalMag += mag;
    }
    if (totalMag <= 0.0) {
      setExerciseError('Muscle distribution magnitudes must sum to a positive value.');
      return null;
    }
    if (Math.abs(totalMag - 1.0) > 1e-12) {
      for (const mName of Object.keys(musclesDistr)) {
        musclesDistr[mName].magnitude /= totalMag;
      }
    }

    const isParametricSmBenchLocal = exerciseForm.angle_model === SM_BENCH_ANGLE_MODEL
      && name.toLowerCase() === 'sm bench';

    return {
      name,
      ...(isParametricSmBenchLocal
        ? {
            angle_model: SM_BENCH_ANGLE_MODEL,
            default_angle: normalizeBenchAngle(exerciseForm.bench_angle),
            min_angle: SM_BENCH_MIN_ANGLE,
            max_angle: SM_BENCH_MAX_ANGLE,
          }
        : {}),
      fatigue,
      load_coeff,
      load_multiplier,
      load_offset,
      is_isolation: !!exerciseForm.is_isolation,
      muscles_distr: musclesDistr
    };
  };

  const onSaveGlobalClick = async () => {
    const name = exerciseForm.name.trim();
    if (!name) {
      setExerciseError('Exercise name is required.');
      return;
    }
    const exists = (exercisesDb || []).some(ex => ex.name.toLowerCase() === name.toLowerCase() && ex.name !== editingOriginalName);
    if (exists) {
      setExerciseError('An exercise with this name already exists.');
      return;
    }
    if (exerciseForm.muscles.length === 0) {
      setExerciseError('At least one muscle group must be selected.');
      return;
    }
    if (exerciseForm.muscles.some(m => !Number.isFinite(Number(m.percentage)) || Number(m.percentage) < 0)) {
      setExerciseError('Muscle percentages must be non-negative.');
      return;
    }
    const totalPct = exerciseForm.muscles.reduce((sum, m) => sum + m.percentage, 0);
    if (totalPct !== 100) {
      setExerciseError(`Total muscle distribution must sum to exactly 100% (currently ${totalPct}%).`);
      return;
    }
    const savedExercise = buildValidatedExercise(name);
    if (!savedExercise) return;
    const errMsg = await handleSaveExercise(savedExercise, editingOriginalName);
    if (errMsg) setExerciseError(errMsg);
  };

  const onSaveOverrideClick = () => {
    if (!currentProgram) {
      setExerciseError('Create or select a program before saving program-specific overrides.');
      return;
    }
    const name = exerciseForm.name.trim();
    if (!name) {
      setExerciseError('Exercise name is required.');
      return;
    }
    if (exerciseForm.muscles.length === 0) {
      setExerciseError('At least one muscle group must be selected.');
      return;
    }
    if (exerciseForm.muscles.some(m => !Number.isFinite(Number(m.percentage)) || Number(m.percentage) < 0)) {
      setExerciseError('Muscle percentages must be non-negative.');
      return;
    }
    const totalPct = exerciseForm.muscles.reduce((sum, m) => sum + m.percentage, 0);
    if (totalPct !== 100) {
      setExerciseError(`Total muscle distribution must sum to exactly 100% (currently ${totalPct}%).`);
      return;
    }
    const validated = buildValidatedExercise(name);
    if (!validated) return;
    handleSaveExerciseForProgramOnly(validated, editingOriginalName || name);
  };

  const onRemoveOverrideClick = () => {
    handleRemoveOverride(editingOriginalName || exerciseForm.name.trim());
  };

  const isParametricSmBench = exerciseForm?.angle_model === SM_BENCH_ANGLE_MODEL;
  const currentBenchAngle = normalizeBenchAngle(exerciseForm?.bench_angle ?? SM_BENCH_DEFAULT_ANGLE);
  const angleDraft = (angleDraftState && angleDraftState.forName === exerciseForm?.name && angleDraftState.forAngle === currentBenchAngle)
    ? angleDraftState.text
    : null;
  const setAngleDraft = (text) => {
    setAngleDraftState(text === null ? null : { forName: exerciseForm?.name, forAngle: currentBenchAngle, text });
  };

  const applyBenchAngle = (rawAngle) => {
    const nextAngle = normalizeBenchAngle(rawAngle, currentBenchAngle);
    const evaluated = evaluateSmBenchFunctional(nextAngle);
    setExerciseForm({
      ...exerciseForm,
      bench_angle: nextAngle,
      fatigue: evaluated.fatigue,
      load_coeff: evaluated.load_coeff,
      muscles: musclesDistrToFormMuscles(evaluated.muscles_distr),
    });
    setEditingCurveIndex(null);
    setCurveSnapshot(null);
    setExerciseError('');
  };

  const muscleSum = useMemo(() => {
    return (exerciseForm?.muscles || []).reduce((sum, m) => sum + m.percentage, 0);
  }, [exerciseForm]);

  if (!showExerciseModal) return null;

  const isInvalid = muscleSum !== 100;
  const disabledStyle = { opacity: isInvalid ? 0.6 : 1, cursor: isInvalid ? 'not-allowed' : 'pointer' };
  const fieldInputStyle = {
    width: '100%',
    padding: '8px 14px',
    fontSize: '0.88rem',
    background: 'var(--bg-primary)',
    border: '1px solid var(--border-color)',
    color: 'var(--text-primary)',
    borderRadius: 'var(--button-radius)',
    outline: 'none',
  };
  const fieldLabelStyle = {
    display: 'block',
    fontSize: '0.72rem',
    fontWeight: 600,
    color: 'var(--text-secondary)',
    marginBottom: '5px',
    letterSpacing: '0.02em',
  };
  const numericFields = [
    { key: 'fatigue', label: 'Fatigue (0.0 – 10.0)', min: '0', max: '10', step: '0.1' },
    { key: 'load_coeff', label: 'Load Coefficient', min: '0', max: '2', step: '0.01' },
    { key: 'load_multiplier', label: 'Load Multiplier', min: '0.1', max: '10', step: '0.1' },
    { key: 'load_offset', label: 'Load Offset (kg)', min: '-100', max: '100', step: '0.5' },
  ];

  return (
    <div className="modal-overlay" style={{ background: 'var(--bg-primary)', backdropFilter: 'none' }} onClick={() => setShowExerciseModal(false)}>
      <div className="modal-card" style={{ width: '100vw', height: '100vh', maxWidth: '100vw', maxHeight: '100vh', borderRadius: 0, border: 'none', background: 'var(--bg-primary)', backdropFilter: 'none', boxShadow: 'none', display: 'flex', flexDirection: 'column' }} onClick={(e) => e.stopPropagation()}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: '1px solid var(--border-color)', padding: isMobile ? '12px 14px' : '16px 20px', background: 'var(--bg-primary)' }}>
          <h3 className="modal-title" style={{ borderBottom: 'none', padding: 0, margin: 0 }}>{editingExercise ? 'Edit Exercise' : 'Add Exercise'}</h3>
          {editingExercise && (
            <button
              className="btn btn-danger"
              style={{ padding: '6px 12px', fontSize: '0.78rem', display: 'flex', alignItems: 'center', gap: '6px' }}
              onClick={() => handleDeleteExercise(editingExercise.name)}
            >
              <Trash2 size={13} /> Delete Exercise
            </button>
          )}
        </div>
        <div className="modal-body" style={{ overflowY: 'auto', flex: 1, padding: isMobile ? '10px 8px 20px 8px' : '20px 16px', display: 'flex', flexDirection: 'column', gap: isMobile ? '8px' : '14px' }}>
          
          <div style={{
            background: 'var(--bg-secondary)',
            border: '1px solid var(--border-color)',
            borderRadius: 'var(--card-radius)',
            padding: isMobile ? '12px' : '14px 16px',
            boxShadow: 'var(--card-shadow)',
            display: 'flex',
            flexDirection: 'column',
            gap: '12px',
          }}>
            <div>
              <label style={fieldLabelStyle}>Exercise Name</label>
              <input
                type="text"
                className="modal-input"
                style={fieldInputStyle}
                placeholder="e.g. Incline Bench Press"
                value={exerciseForm.name}
                onChange={(e) => {
                  setExerciseForm({ ...exerciseForm, name: e.target.value });
                  setExerciseError('');
                }}
              />
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
              {numericFields.map(({ key, label, min, max, step }) => (
                <div key={key}>
                  <label style={fieldLabelStyle}>{label}</label>
                  <input
                    type="number"
                    className="modal-input"
                    style={fieldInputStyle}
                    min={min}
                    max={max}
                    step={step}
                    value={exerciseForm[key]}
                    onChange={(e) => setExerciseForm({ ...exerciseForm, [key]: e.target.value })}
                  />
                </div>
              ))}
            </div>

            <div
              role="switch"
              aria-checked={exerciseForm.is_isolation}
              tabIndex={0}
              onClick={() => setExerciseForm({ ...exerciseForm, is_isolation: !exerciseForm.is_isolation })}
              onKeyDown={(e) => {
                if (e.key === ' ' || e.key === 'Enter') {
                  e.preventDefault();
                  setExerciseForm({ ...exerciseForm, is_isolation: !exerciseForm.is_isolation });
                }
              }}
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                paddingTop: '10px',
                borderTop: '1px solid rgba(255, 255, 255, 0.06)',
                cursor: 'pointer',
                userSelect: 'none',
              }}
            >
              <span style={{ fontSize: '0.84rem', fontWeight: 500, color: 'var(--text-primary)' }}>
                Isolation Exercise
              </span>
              <span
                style={{
                  position: 'relative',
                  width: '38px',
                  height: '22px',
                  borderRadius: 'var(--button-radius)',
                  background: exerciseForm.is_isolation ? 'var(--accent-primary)' : 'rgba(255, 255, 255, 0.14)',
                  transition: 'background 0.2s ease',
                  flexShrink: 0,
                }}
              >
                <span
                  style={{
                    position: 'absolute',
                    top: '3px',
                    left: exerciseForm.is_isolation ? '19px' : '3px',
                    width: '16px',
                    height: '16px',
                    borderRadius: '50%',
                    background: 'var(--white)',
                    transition: 'left 0.2s cubic-bezier(0.4, 0, 0.2, 1)',
                    boxShadow: '0 1px 3px rgba(0, 0, 0, 0.4)',
                  }}
                />
              </span>
            </div>
          </div>

          {isParametricSmBench && (
            <div style={{
              background: 'var(--bg-secondary)',
              border: '1px solid var(--border-color)',
              borderRadius: 'var(--card-radius)',
              padding: isMobile ? '12px' : '14px 16px',
              boxShadow: 'var(--card-shadow)',
              display: 'flex',
              flexDirection: 'column',
              gap: '10px',
            }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                  <span style={{ fontSize: '0.88rem', fontWeight: 600, color: 'var(--text-primary)' }}>
                    Bench Incline Angle
                  </span>
                  <span style={{
                    fontSize: '0.68rem',
                    fontWeight: 600,
                    padding: '2px 8px',
                    borderRadius: 'var(--button-radius)',
                    background: 'var(--accent-primary-subtle)',
                    color: 'var(--accent-primary)',
                    border: '1px solid var(--accent-primary-glow)',
                  }}>
                    {getBenchAngleZoneLabel(currentBenchAngle)}
                  </span>
                </div>
                <span style={{
                  fontSize: '0.72rem',
                  fontWeight: 600,
                  color: 'var(--text-secondary)',
                  background: 'var(--bg-primary)',
                  border: '1px solid var(--border-color)',
                  padding: '3px 9px',
                  borderRadius: 'var(--button-radius)',
                  fontVariantNumeric: 'tabular-nums',
                }}>
                  Log as: <strong style={{ color: 'var(--text-primary)' }}>{formatSmBenchName(currentBenchAngle)}</strong>
                </span>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <button
                  type="button"
                  aria-label="Decrease bench angle"
                  disabled={currentBenchAngle <= SM_BENCH_MIN_ANGLE}
                  onClick={() => {
                    setAngleDraft(null);
                    applyBenchAngle(currentBenchAngle - 1);
                  }}
                  style={{
                    width: '36px',
                    height: '36px',
                    borderRadius: 'var(--button-radius)',
                    background: 'var(--bg-primary)',
                    border: '1px solid var(--border-color)',
                    color: 'var(--text-primary)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    cursor: currentBenchAngle <= SM_BENCH_MIN_ANGLE ? 'not-allowed' : 'pointer',
                    opacity: currentBenchAngle <= SM_BENCH_MIN_ANGLE ? 0.4 : 1,
                    flexShrink: 0,
                  }}
                >
                  <Minus size={14} />
                </button>

                <div style={{
                  position: 'relative',
                  width: '92px',
                  flexShrink: 0,
                }}>
                  <input
                    type="number"
                    aria-label="Bench incline angle in degrees"
                    min={SM_BENCH_MIN_ANGLE}
                    max={SM_BENCH_MAX_ANGLE}
                    step="1"
                    className="modal-input"
                    style={{
                      ...fieldInputStyle,
                      padding: '8px 24px 8px 10px',
                      textAlign: 'center',
                      fontWeight: 700,
                      fontVariantNumeric: 'tabular-nums',
                    }}
                    value={angleDraft !== null ? angleDraft : currentBenchAngle}
                    onChange={(e) => {
                      const raw = e.target.value;
                      if (/^-?\d+$/.test(raw.trim())) {
                        const parsed = parseInt(raw.trim(), 10);
                        if (parsed >= SM_BENCH_MIN_ANGLE && parsed <= SM_BENCH_MAX_ANGLE) {
                          setAngleDraft(null);
                          applyBenchAngle(parsed);
                          return;
                        }
                      }
                      setAngleDraft(raw);
                    }}
                    onBlur={() => {
                      if (angleDraft !== null && angleDraft.trim() !== '' && angleDraft.trim() !== '-') {
                        applyBenchAngle(parseInt(angleDraft.trim(), 10));
                      }
                      setAngleDraft(null);
                    }}
                  />
                  <span style={{
                    position: 'absolute',
                    right: '10px',
                    top: '50%',
                    transform: 'translateY(-50%)',
                    fontSize: '0.84rem',
                    fontWeight: 600,
                    color: 'var(--text-muted)',
                    pointerEvents: 'none',
                  }}>
                    °
                  </span>
                </div>

                <button
                  type="button"
                  aria-label="Increase bench angle"
                  disabled={currentBenchAngle >= SM_BENCH_MAX_ANGLE}
                  onClick={() => {
                    setAngleDraft(null);
                    applyBenchAngle(currentBenchAngle + 1);
                  }}
                  style={{
                    width: '36px',
                    height: '36px',
                    borderRadius: 'var(--button-radius)',
                    background: 'var(--bg-primary)',
                    border: '1px solid var(--border-color)',
                    color: 'var(--text-primary)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    cursor: currentBenchAngle >= SM_BENCH_MAX_ANGLE ? 'not-allowed' : 'pointer',
                    opacity: currentBenchAngle >= SM_BENCH_MAX_ANGLE ? 0.4 : 1,
                    flexShrink: 0,
                  }}
                >
                  <Plus size={14} />
                </button>

                <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: '4px', minWidth: 0 }}>
                  <input
                    type="range"
                    aria-label="Bench incline angle slider"
                    min={SM_BENCH_MIN_ANGLE}
                    max={SM_BENCH_MAX_ANGLE}
                    step="1"
                    value={currentBenchAngle}
                    onChange={(e) => {
                      setAngleDraft(null);
                      applyBenchAngle(parseInt(e.target.value, 10));
                    }}
                    style={{
                      width: '100%',
                      accentColor: 'var(--accent-primary)',
                      cursor: 'pointer',
                    }}
                  />
                  <div style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    fontSize: '0.64rem',
                    color: 'var(--text-muted)',
                    fontVariantNumeric: 'tabular-nums',
                  }}>
                    <span>-30°</span>
                    <span>0°</span>
                    <span>30°</span>
                    <span>60°</span>
                    <span>90°</span>
                  </div>
                </div>
              </div>

              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                {SM_BENCH_PRESET_ANGLES.map((preset) => {
                  const active = currentBenchAngle === preset;
                  return (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => {
                        setAngleDraft(null);
                        applyBenchAngle(preset);
                      }}
                      style={{
                        padding: '4px 9px',
                        borderRadius: 'var(--button-radius)',
                        fontSize: '0.72rem',
                        fontWeight: 600,
                        fontVariantNumeric: 'tabular-nums',
                        cursor: 'pointer',
                        background: active ? 'var(--accent-primary)' : 'var(--bg-primary)',
                        color: active ? 'var(--accent-primary-contrast, var(--white))' : 'var(--text-secondary)',
                        border: active ? '1px solid var(--accent-primary)' : '1px solid var(--border-color)',
                      }}
                    >
                      {preset === 0 ? '0° Flat' : `${preset}°`}
                    </button>
                  );
                })}
              </div>

              <p style={{ margin: 0, fontSize: '0.72rem', color: 'var(--text-muted)', lineHeight: 1.45 }}>
                Tension curves, muscle distribution, fatigue, and load coefficient are computed continuously for any integer bench angle ({SM_BENCH_MIN_ANGLE}° to {SM_BENCH_MAX_ANGLE}°). Use e.g. <strong style={{ color: 'var(--text-secondary)' }}>27 SM Bench</strong> in any logbook.
              </p>
            </div>
          )}

          <div>
            {exerciseForm.muscles.length > 0 && (
              <ExerciseTensionSection
                chartData={chartData}
                muscles={exerciseForm.muscles}
                chartColors={chartColors}
                isMobile={isMobile}
              />
            )}
            
            {exerciseForm.muscles.length === 0 ? (
              <p style={{ fontSize: '0.8rem', color: 'var(--text-muted)', fontStyle: 'italic', margin: '8px 0' }}>
                No muscle groups assigned yet. Select a muscle below to add it.
              </p>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: isMobile ? '8px' : '10px' }}>
                {exerciseForm.muscles.map((m, index) => {
                  const dotColor = chartColors[index % chartColors.length];
                  const isExpanded = editingCurveIndex === index;
                  return (
                  <div
                    key={m.name}
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      background: 'var(--bg-secondary)',
                      padding: isMobile ? '12px' : '14px 16px',
                      borderRadius: 'var(--card-radius)',
                      border: isExpanded ? '1px solid var(--border-color-hover)' : '1px solid var(--border-color)',
                      boxShadow: 'var(--card-shadow)',
                      transition: 'border-color 0.25s ease',
                    }}
                  >
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                        <span style={{ fontSize: '0.9rem', fontWeight: 600, display: 'flex', alignItems: 'center', gap: '7px' }}>
                          <span style={{ display: 'inline-block', width: '8px', height: '8px', borderRadius: '50%', background: dotColor }}></span>
                          {m.name}
                        </span>
                        <button
                          type="button"
                          className="btn-icon-small"
                          style={{ background: 'rgba(239, 68, 68, 0.1)', color: '#ef4444', border: '1px solid rgba(239, 68, 68, 0.2)', width: '24px', height: '24px', display: 'flex', alignItems: 'center', justifyContent: 'center' }}
                          onClick={() => {
                            if (!window.confirm(`Remove "${m.name}" from this exercise?`)) return;
                            const updated = exerciseForm.muscles.filter((_, i) => i !== index);
                            setExerciseForm({ ...exerciseForm, muscles: updated });
                            if (editingCurveIndex === index) {
                              setEditingCurveIndex(null);
                              setCurveSnapshot(null);
                            } else if (editingCurveIndex !== null && editingCurveIndex > index) {
                              setEditingCurveIndex(editingCurveIndex - 1);
                            }
                            setExerciseError('');
                          }}
                        >
                          ×
                        </button>
                      </div>
                      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '12px' }}>
                        <div style={{ gridColumn: 'span 2', display: 'flex', alignItems: 'flex-end', gap: '8px' }}>
                          {isExpanded ? (
                            <>
                              <button
                                type="button"
                                className="btn btn-outline"
                                style={{ flex: 1, padding: '6px 10px', fontSize: '0.8rem', height: '36px' }}
                                onClick={() => {
                                  if (curveSnapshot) {
                                    const updated = [...exerciseForm.muscles];
                                    updated[index] = { ...updated[index], ...curveSnapshot };
                                    setExerciseForm({ ...exerciseForm, muscles: updated });
                                  }
                                  setEditingCurveIndex(null);
                                  setCurveSnapshot(null);
                                }}
                              >
                                Cancel
                              </button>
                              <button
                                type="button"
                                className="btn btn-primary"
                                style={{ flex: 1, padding: '6px 10px', fontSize: '0.8rem', height: '36px' }}
                                onClick={() => {
                                  setEditingCurveIndex(null);
                                  setCurveSnapshot(null);
                                }}
                              >
                                Done
                              </button>
                            </>
                          ) : (
                            <button 
                              type="button" 
                              className="btn btn-outline"
                              style={{ width: '100%', padding: '6px 10px', fontSize: '0.8rem', height: '36px' }}
                              onClick={() => {
                                setCurveSnapshot({
                                  x0: m.x0, y0: m.y0,
                                  x1: m.x1, y1: m.y1,
                                  x2: m.x2, y2: m.y2,
                                  x3: m.x3, y3: m.y3,
                                });
                                setEditingCurveIndex(index);
                              }}
                            >
                              <Sliders size={14} style={{ marginRight: '6px' }} />
                              Sculpt Curve
                            </button>
                          )}
                        </div>
                        <div>
                          <label style={fieldLabelStyle}>Magnitude (%)</label>
                          <input type="number" className="modal-input" min="0" max="100" step="1" value={m.percentage} onChange={(e) => {
                            const updated = [...exerciseForm.muscles];
                            updated[index] = { ...m, percentage: Math.max(0, parseInt(e.target.value, 10) || 0) };
                            setExerciseForm({ ...exerciseForm, muscles: updated });
                          }} style={fieldInputStyle} />
                        </div>
                      </div>
                    </div>

                    {/* Smoothly expanding curve sculptor inside the muscle card */}
                    <div
                      style={{
                        display: 'grid',
                        gridTemplateRows: isExpanded ? '1fr' : '0fr',
                        opacity: isExpanded ? 1 : 0,
                        marginTop: isExpanded ? '12px' : '0px',
                        transition: 'grid-template-rows 0.28s cubic-bezier(0.4, 0, 0.2, 1), opacity 0.22s ease, margin-top 0.28s cubic-bezier(0.4, 0, 0.2, 1)',
                      }}
                    >
                      <div style={{ overflow: 'hidden' }}>
                        <div style={{
                          paddingTop: '12px',
                          borderTop: '1px solid rgba(255,255,255,0.06)',
                          display: 'flex',
                          flexDirection: 'column',
                          alignItems: 'center',
                        }}>
                          <BezierEditor 
                            value={m}
                            onChange={(newCurve) => {
                              const updated = [...exerciseForm.muscles];
                              updated[index] = { ...updated[index], ...newCurve };
                              setExerciseForm({ ...exerciseForm, muscles: updated });
                            }}
                          />
                          <p style={{ fontSize: '0.74rem', color: 'var(--text-muted)', marginTop: '10px', marginBottom: 0, textAlign: 'center', lineHeight: 1.4 }}>
                            Drag the orange points to set initial and final tension.<br/>
                            Drag the blue handles to modify resistance acceleration.
                          </p>
                        </div>
                      </div>
                    </div>
                  </div>
                )})}
              </div>
            )}

            {(() => {
              const available = Object.keys(MUSCLES).filter(m => !exerciseForm.muscles.some(added => added.name === m));
              const scored = muscleSearch
                ? available
                    .map(m => {
                      const n = muscleSearch.toLowerCase();
                      const h = (m + ' ' + MUSCLES[m]).toLowerCase();
                      let ni = 0, score = 0, last = -1;
                      for (let hi = 0; hi < h.length && ni < n.length; hi++) {
                        if (h[hi] === n[ni]) { score += 10 - Math.min(hi - last - 1, 9); last = hi; ni++; }
                      }
                      return { m, score: ni < n.length ? -1 : score };
                    })
                    .filter(x => x.score >= 0)
                    .sort((a, b) => b.score - a.score)
                    .slice(0, 6)
                : [];

              const addMuscle = (name) => {
                const currentSum = exerciseForm.muscles.reduce((sum, x) => sum + x.percentage, 0);
                const defaultPct = Math.max(0, 100 - currentSum);
                setExerciseForm({
                  ...exerciseForm,
                  muscles: [...exerciseForm.muscles, { name, percentage: defaultPct, x0: 0, y0: 1, x1: 0.33, y1: 1, x2: 0.66, y2: 1, x3: 1, y3: 1 }]
                });
                setExerciseError('');
                setMuscleSearch('');
              };

              const hasAvailable = available.length > 0;

              return (
                <div style={{
                  marginTop: isMobile ? '8px' : '14px',
                  background: 'var(--bg-secondary)',
                  border: '1px solid var(--border-color)',
                  borderRadius: 'var(--card-radius)',
                  padding: isMobile ? '12px' : '14px 16px',
                  boxShadow: 'var(--card-shadow)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '12px',
                }}>
                  {hasAvailable && (
                    <div>
                      <label style={fieldLabelStyle}>Add Muscle</label>
                      <input
                        type="text"
                        className="modal-input"
                        style={fieldInputStyle}
                        placeholder="Search muscle to add… (Tab to select top)"
                        value={muscleSearch}
                        onChange={(e) => setMuscleSearch(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Tab' && scored.length > 0) {
                            e.preventDefault();
                            addMuscle(scored[0].m);
                          }
                        }}
                      />
                      {scored.length > 0 && (
                        <div style={{
                          marginTop: '6px',
                          background: 'var(--bg-primary)',
                          border: '1px solid var(--border-color-hover)',
                          borderRadius: 'var(--card-radius)',
                          overflow: 'hidden'
                        }}>
                          {scored.map(({ m }, i) => (
                            <div
                              key={m}
                              style={{
                                padding: '9px 12px', cursor: 'pointer', fontSize: '0.84rem',
                                display: 'flex', justifyContent: 'space-between', alignItems: 'center',
                                color: 'var(--text-primary)',
                                borderBottom: i < scored.length - 1 ? '1px solid rgba(255,255,255,0.05)' : 'none',
                                background: i === 0 ? 'rgba(99,102,241,0.12)' : 'transparent'
                              }}
                              onMouseEnter={e => e.currentTarget.style.background = 'rgba(99,102,241,0.22)'}
                              onMouseLeave={e => e.currentTarget.style.background = i === 0 ? 'rgba(99,102,241,0.12)' : 'transparent'}
                              onMouseDown={(e) => { e.preventDefault(); addMuscle(m); }}
                            >
                              <span>
                                {i === 0 && <span style={{ fontSize: '0.65rem', color: 'var(--accent-primary)', marginRight: '6px', border: '1px solid rgba(99,102,241,0.4)', borderRadius: 'var(--button-radius)', padding: '1px 6px' }}>Tab ↵</span>}
                                {m}
                              </span>
                              <span style={{ fontSize: '0.72rem', color: 'var(--accent-secondary)', background: 'rgba(6,182,212,0.12)', padding: '2px 8px', borderRadius: 'var(--button-radius)' }}>{MUSCLES[m]}</span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  {/* Muscle validation bar */}
                  <div style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '6px',
                    paddingTop: hasAvailable ? '10px' : 0,
                    borderTop: hasAvailable ? '1px solid rgba(255, 255, 255, 0.06)' : 'none',
                  }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '0.78rem' }}>
                      <span style={{ color: 'var(--text-secondary)', fontWeight: 500 }}>Distribution Total</span>
                      <span style={{ fontWeight: 600, color: muscleSum === 100 ? '#22c55e' : '#ef4444' }}>
                        {muscleSum}% / 100%
                      </span>
                    </div>
                    <div style={{ height: '6px', background: 'var(--bg-primary)', borderRadius: '999px', overflow: 'hidden', border: '1px solid rgba(255,255,255,0.05)' }}>
                      <div style={{
                        height: '100%',
                        width: `${Math.min(100, muscleSum)}%`,
                        background: muscleSum === 100 ? '#22c55e' : '#eab308',
                        borderRadius: '999px',
                        transition: 'width 0.2s ease, background-color 0.2s ease'
                      }} />
                    </div>
                  </div>
                </div>
              );
            })()}

          </div>

          {exerciseError && <div className="modal-error" style={{ marginTop: '4px' }}>{exerciseError}</div>}

        </div>
        <div className="modal-actions" style={{ background: 'var(--bg-primary)' }}>
          {currentHasOverride && (
            <button
              className="btn btn-danger"
              style={{ marginRight: 'auto' }}
              onClick={onRemoveOverrideClick}
            >
              Remove Override
            </button>
          )}
          <button className="btn" onClick={() => setShowExerciseModal(false)}>
            Cancel
          </button>
          <button
            className="btn btn-primary"
            onClick={onSaveOverrideClick}
            disabled={isInvalid}
            style={disabledStyle}
          >
            Save for {currentProgram} Only
          </button>
          <button
            className="btn btn-success-solid"
            onClick={onSaveGlobalClick}
            disabled={isInvalid}
            style={disabledStyle}
          >
            Save Globally
          </button>
        </div>
      </div>
    </div>
  );
};
