import { useState, useEffect, useMemo, useRef } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import 'katex/dist/katex.min.css';
import { Settings, Target, BookOpen, Sliders, Activity, Scale, Play, Save, Bot } from 'lucide-react';
import { MUSCLES } from '../parser';
import { WorkoutSolver, calculateRest } from '../solver';
import { migrateLegacySmBenchExercises } from '../benchAngleModel';
import defaultExercises from '../defaultExercises.json';

const MACRO_MUSCLES = Array.from(new Set(Object.values(MUSCLES))).sort();

const MACRO_SUB_MAP = {};
Object.entries(MUSCLES).forEach(([sub, macro]) => {
  if (!MACRO_SUB_MAP[macro]) MACRO_SUB_MAP[macro] = [];
  MACRO_SUB_MAP[macro].push(sub);
});

const CURVE_OPTIONS = [
  { id: 'constant', label: 'Constant (Flat)' },
  { id: 'sigmoid', label: 'Sigmoid (Contraction Emphasis)' },
  { id: 'inv_sigmoid', label: 'Inverse Sigmoid (Stretch Emphasis)' },
  { id: 'linear', label: 'Linear Decreasing' }
];

const buildDefaultVolumeDist = (exercises) => {
  const dbSubSet = new Set();
  (exercises || []).forEach(ex => {
    Object.keys(ex?.muscles_distr || {}).forEach(s => dbSubSet.add(s));
  });
  const activeMacros = MACRO_MUSCLES.filter(m =>
    MACRO_SUB_MAP[m].some(s => dbSubSet.has(s))
  );
  const activeSet = new Set(activeMacros);

  const initial = { macros: {}, subs: {} };
  const numActive = activeMacros.length || MACRO_MUSCLES.length;
  const baseMacroPct = Math.floor(100 / numActive);
  let macroRemainder = 100 - baseMacroPct * numActive;

  MACRO_MUSCLES.forEach(m => {
    if (activeSet.has(m)) {
      initial.macros[m] = baseMacroPct + (macroRemainder > 0 ? 1 : 0);
      macroRemainder--;
    } else {
      initial.macros[m] = 0;
    }

    initial.subs[m] = {};
    const allSubs = MACRO_SUB_MAP[m];
    const activeSubs = allSubs.filter(s => dbSubSet.has(s));
    const targetSubs = activeSubs.length > 0 ? activeSubs : allSubs;
    const targetSubSet = new Set(targetSubs);
    const baseSubPct = Math.floor(100 / targetSubs.length);
    let subRemainder = 100 - baseSubPct * targetSubs.length;

    allSubs.forEach(s => {
      if (targetSubSet.has(s)) {
        initial.subs[m][s] = baseSubPct + (subRemainder > 0 ? 1 : 0);
        subRemainder--;
      } else {
        initial.subs[m][s] = 0;
      }
    });
  });
  return initial;
};

export default function GeneratorConfig({ isMobile, activeProfile = '', onProgramCreated }) {
  // ===== HOOKS — must be called unconditionally before any early return =====
  const [markdownContent, setMarkdownContent] = useState('');

  // Form State
  const [globalParams, setGlobalParams] = useState({
    days: 4,
    minSets: 1, maxSets: 6,
    minReps: 5, maxReps: 20,
    minEx: 3, maxEx: 10,
    iterations: 10000,
    calibrationSteps: 1000
  });

  const [isGenerating, setIsGenerating] = useState(false);
  const [generatedResult, setGeneratedResult] = useState(null);
  const [error, setError] = useState(null);
  const [rightTab, setRightTab] = useState('info');

  const [weights, setWeights] = useState({
    curve: '0',
    vol: '0',
    ton: '0',
    tut: '0',
    distr: '0',
    variety: '0',
    balance: '0'
  });
  const mountedRef = useRef(true);
  const runIdRef = useRef(0);
  const solverWorkerRef = useRef(null);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      runIdRef.current += 1;
      if (solverWorkerRef.current) {
        solverWorkerRef.current.terminate();
        solverWorkerRef.current = null;
      }
    };
  }, []);

  const parseGlobalInt = (val) => {
    if (val === '') return '';
    const parsed = parseInt(val, 10);
    return Number.isFinite(parsed) ? parsed : '';
  };

  const calculateSoftmax = (wObj) => {
    const keys = Object.keys(wObj);
    const numericVals = keys.map(k => {
      const n = parseFloat(wObj[k]);
      return Number.isFinite(n) ? n : 0;
    });
    // Numerical stabilization trick for Softmax: subtract maximum to avoid Infinity
    const maxVal = Math.max(...numericVals);
    const expValues = numericVals.map(v => Math.exp(v - maxVal));
    const sumExp = expValues.reduce((a, b) => a + b, 0);
    const normalized = {};
    keys.forEach((k, i) => {
      normalized[k] = expValues[i] / sumExp;
    });
    return normalized;
  };

  const normalizedWeights = useMemo(() => calculateSoftmax(weights), [weights]);

  const [targets, setTargets] = useState({
    vol: 70,
    ton: 70,
    tut: 74
  });

  const [muscleCurves, setMuscleCurves] = useState(() => {
    const initial = {};
    MACRO_MUSCLES.forEach(m => initial[m] = 'inv_sigmoid');
    return initial;
  });


  const [volumeDist, setVolumeDist] = useState(() => buildDefaultVolumeDist(defaultExercises));
  const volumeDistTouchedRef = useRef(false);
  const loadedExercisesRef = useRef(null);

  const [expandedMacro, setExpandedMacro] = useState(null);

  useEffect(() => {
    if (isMobile) return;
    fetch('/api/exercises')
      .then(res => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json();
      })
      .then(exs => {
        if (mountedRef.current && Array.isArray(exs) && exs.length > 0) {
          const migrated = migrateLegacySmBenchExercises(exs);
          loadedExercisesRef.current = migrated;
          if (!volumeDistTouchedRef.current) {
            setVolumeDist(buildDefaultVolumeDist(migrated));
          }
        }
      })
      .catch(() => {
        // Keep bundled defaultExercises fallback on error
      });

    fetch('/GENERATOR_MATH_MODEL.md')
      .then(res => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.text();
      })
      .then(text => {
        if (mountedRef.current) setMarkdownContent(text);
      })
      .catch(err => console.error("Failed to load Markdown", err));
  }, [isMobile]);

  // ===== EVENT HANDLERS =====
  const handleGenerate = async () => {
    const currentRunId = ++runIdRef.current;
    const shouldCancel = () => !mountedRef.current || runIdRef.current !== currentRunId;

    setIsGenerating(true);
    setError(null);
    setGeneratedResult(null);

    try {
      const toInt = (v, fallback) => {
        const n = Number(v);
        return Number.isFinite(n) && v !== '' ? Math.floor(n) : fallback;
      };
      const minSets = Math.max(1, toInt(globalParams.minSets, 1));
      const maxSets = Math.max(minSets, toInt(globalParams.maxSets, minSets));
      const minReps = Math.max(1, toInt(globalParams.minReps, 1));
      const maxReps = Math.max(minReps, toInt(globalParams.maxReps, minReps));
      const minEx = Math.max(1, toInt(globalParams.minEx, 1));
      const maxEx = Math.max(minEx, toInt(globalParams.maxEx, minEx));
      const payload = {
        days: Math.max(1, toInt(globalParams.days, 4)),
        min_sets: minSets, max_sets: maxSets,
        min_reps: minReps, max_reps: maxReps,
        min_ex: minEx, max_ex: maxEx,
        iterations: Math.max(0, toInt(globalParams.iterations, 10000)),
        calibration_steps: Math.min(5000, Math.max(0, toInt(globalParams.calibrationSteps, 1000))),
        weights: normalizedWeights,
        target_ratios: {
          vol: targets.vol / 100,
          ton: targets.ton / 100,
          tut: targets.tut / 100
        },
        muscle_targets: muscleCurves,
        volume_dist: volumeDist
      };

      let exercises = loadedExercisesRef.current;
      if (!exercises) {
        const exRes = await fetch('/api/exercises');
        if (!exRes.ok) throw new Error('Failed to load exercises database');
        exercises = migrateLegacySmBenchExercises(await exRes.json());
        loadedExercisesRef.current = exercises;
      }
      if (shouldCancel()) return;

      if (solverWorkerRef.current) {
        solverWorkerRef.current.terminate();
        solverWorkerRef.current = null;
      }

      let data;
      if (typeof Worker !== 'undefined') {
        data = await new Promise((resolve, reject) => {
          const worker = new Worker(new URL('../solverWorker.js', import.meta.url), { type: 'module' });
          solverWorkerRef.current = worker;
          worker.onmessage = (event) => {
            const msg = event.data || {};
            if (msg.runId !== currentRunId) return;
            worker.terminate();
            if (solverWorkerRef.current === worker) solverWorkerRef.current = null;
            if (msg.type === 'cancelled') {
              resolve(null);
            } else if (msg.type === 'error') {
              reject(new Error(msg.message || 'Solver failed'));
            } else {
              resolve({
                success: true,
                days: msg.days,
                final_cost: msg.finalCost,
              });
            }
          };
          worker.onerror = (err) => {
            worker.terminate();
            if (solverWorkerRef.current === worker) solverWorkerRef.current = null;
            reject(new Error(err?.message || 'Solver worker failed'));
          };
          worker.postMessage({ type: 'run', runId: currentRunId, payload, exercises });
        });
        if (!data || shouldCancel()) return;
      } else {
        const solver = new WorkoutSolver(payload, exercises);
        const { bestState, bestCost, cancelled } = await solver.solve(
          payload.iterations ?? 10000,
          50.0,
          null,
          null,
          shouldCancel
        );
        if (cancelled || shouldCancel() || !bestState) return;

        const outDays = bestState.days.map((day) => day.map((ex) => {
          const muscles = Object.entries(ex.exercise.muscles_distr || {})
            .sort(([, a], [, b]) => {
              const magA = typeof a === 'number' ? a : (a?.magnitude || 0);
              const magB = typeof b === 'number' ? b : (b?.magnitude || 0);
              return magB - magA;
            })
            .slice(0, 2)
            .map(([m]) => m)
            .join(', ');
          return {
            exercise: ex.exercise.name,
            rest: calculateRest(ex.exercise.fatigue),
            muscles,
            sets: ex.sets.map(s => ({
              base_reps: s.base_reps,
              partial_reps: s.partial_reps,
              rpe: s.rpe
            }))
          };
        }));

        data = {
          success: true,
          days: outDays,
          final_cost: bestCost
        };
      }

      setGeneratedResult(data);
      setRightTab('result');
    } catch (err) {
      if (!shouldCancel()) {
        console.error(err);
        setError(err.message);
      }
    } finally {
      if (!shouldCancel()) {
        setIsGenerating(false);
      }
    }
  };

  const handleSaveProgram = async () => {
    if (!generatedResult) return;

    let markdown = '';
    generatedResult.days.forEach((day, idx) => {
      markdown += `# ${idx + 1}\nDates:\n\n`;
      day.forEach(ex => {
        markdown += `${ex.exercise} | ${ex.rest} |\n`;
        const setsStr = ex.sets.map(s => {
          let str = s.base_reps.toString();
          if (s.partial_reps > 0) str += `+${s.partial_reps}`;
          if (s.rpe !== undefined && s.rpe !== 9.0) str += `@${s.rpe}`;
          return str;
        }).join(', ');
        markdown += `0..${setsStr}\n\n`; // 0 is a dummy load
      });
    });

    const rawName = prompt("Enter the name of the new program (e.g. AI_Program):", "AI_Program");
    if (!rawName) return;
    const programName = rawName.trim();
    if (!programName || programName.toLowerCase() === 'profile') {
      alert('Please enter a valid program name ("profile" is reserved).');
      return;
    }

    try {
      const res = await fetch('/api/programs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: programName, profile: activeProfile, content: markdown })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      onProgramCreated?.(data.name);
      alert("Program saved successfully! You can now find it in the Logbook.");
    } catch (err) {
      alert("Error during saving: " + err.message);
    }
  };

  const handleWeightChange = (key, val) => {
    setWeights(prev => ({ ...prev, [key]: val }));
  };

  const handleVolumeChange = (type, macro, sub, val) => {
    volumeDistTouchedRef.current = true;
    const v = parseInt(val) || 0;
    setVolumeDist(prev => {
      const next = { ...prev };
      if (type === 'macro') {
        next.macros = { ...prev.macros, [macro]: v };
      } else {
        next.subs = { ...prev.subs, [macro]: { ...prev.subs[macro], [sub]: v } };
      }
      return next;
    });
  };

  // ===== DERIVED VALUES =====
  const macroSum = Object.values(volumeDist.macros).reduce((a, b) => a + b, 0);
  const isMacroValid = macroSum === 100;
  const invalidSubs = Object.keys(volumeDist.subs).filter(m => {
    return Object.values(volumeDist.subs[m]).reduce((a, b) => a + b, 0) !== 100;
  });
  const isVolumeValid = isMacroValid && invalidSubs.length === 0;

  // ===== MOBILE EARLY RETURN =====
  if (isMobile) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', height: '100%', textAlign: 'center', padding: '40px 20px', color: 'var(--text-muted)' }}>
        <Bot size={48} color="var(--accent-primary)" style={{ marginBottom: '16px' }} />
        <h2 style={{ color: 'var(--text-primary)', marginBottom: '12px' }}>Generator Mobile</h2>
        <p>Work in progress...<br />Please use the desktop version for now.</p>
      </div>
    );
  }

  // ===== DESKTOP RENDER =====
  return (
    <div className="generator-container" style={{ display: 'flex', gap: '20px', height: '100%', overflow: 'hidden' }}>

      {/* Left Pane: Configuration UI */}
      <div className="config-pane" style={{ flex: '1', overflowY: 'auto', padding: '20px', background: 'var(--bg-secondary)', borderRadius: 'var(--card-radius)', border: '1px solid #333' }}>
        <h2 style={{ display: 'flex', alignItems: 'center', gap: '10px', fontSize: '1.2rem', marginBottom: '20px', borderBottom: '1px solid #333', paddingBottom: '10px' }}>
          <Settings size={20} color="#007aff" /> Generator Configuration (WIP)
        </h2>

        {/* Global Params */}
        <div className="config-section" style={{ marginBottom: '25px', background: '#262626', padding: '15px', borderRadius: 'var(--card-radius)' }}>
          <h3 style={{ fontSize: '1rem', marginBottom: '15px', display: 'flex', alignItems: 'center', gap: '8px' }}>
            <Activity size={16} /> Global Limits
          </h3>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '15px' }}>
            <div>
              <label style={{ display: 'block', fontSize: '0.8rem', color: '#8e8e8e', marginBottom: '5px' }}>Days (D) [3-7]</label>
              <input type="number" min="3" max="7" value={globalParams.days} onChange={e => setGlobalParams({...globalParams, days: parseGlobalInt(e.target.value)})} style={{ width: '100%', padding: '8px 14px', borderRadius: 'var(--button-radius)', background: 'var(--bg-secondary)', border: '1px solid #3a3a3a', color: 'var(--white)' }} />
            </div>
            <div>
              <label style={{ display: 'block', fontSize: '0.8rem', color: '#8e8e8e', marginBottom: '5px' }}>Sets (Min - Max)</label>
              <div style={{ display: 'flex', gap: '5px' }}>
                <input type="number" min="1" value={globalParams.minSets} onChange={e => setGlobalParams({...globalParams, minSets: parseGlobalInt(e.target.value)})} style={{ width: '50%', padding: '8px 14px', borderRadius: 'var(--button-radius)', background: 'var(--bg-secondary)', border: '1px solid #3a3a3a', color: 'var(--white)' }} />
                <input type="number" min="1" value={globalParams.maxSets} onChange={e => setGlobalParams({...globalParams, maxSets: parseGlobalInt(e.target.value)})} style={{ width: '50%', padding: '8px 14px', borderRadius: 'var(--button-radius)', background: 'var(--bg-secondary)', border: '1px solid #3a3a3a', color: 'var(--white)' }} />
              </div>
            </div>
            <div>
              <label style={{ display: 'block', fontSize: '0.8rem', color: '#8e8e8e', marginBottom: '5px' }}>Reps (Min - Max)</label>
              <div style={{ display: 'flex', gap: '5px' }}>
                <input type="number" min="1" value={globalParams.minReps} onChange={e => setGlobalParams({...globalParams, minReps: parseGlobalInt(e.target.value)})} style={{ width: '50%', padding: '8px 14px', borderRadius: 'var(--button-radius)', background: 'var(--bg-secondary)', border: '1px solid #3a3a3a', color: 'var(--white)' }} />
                <input type="number" min="1" value={globalParams.maxReps} onChange={e => setGlobalParams({...globalParams, maxReps: parseGlobalInt(e.target.value)})} style={{ width: '50%', padding: '8px 14px', borderRadius: 'var(--button-radius)', background: 'var(--bg-secondary)', border: '1px solid #3a3a3a', color: 'var(--white)' }} />
              </div>
            </div>
            <div>
              <label style={{ display: 'block', fontSize: '0.8rem', color: '#8e8e8e', marginBottom: '5px' }}>Exercises/Day (Min - Max)</label>
              <div style={{ display: 'flex', gap: '5px' }}>
                <input type="number" min="1" value={globalParams.minEx} onChange={e => setGlobalParams({...globalParams, minEx: parseGlobalInt(e.target.value)})} style={{ width: '50%', padding: '8px 14px', borderRadius: 'var(--button-radius)', background: 'var(--bg-secondary)', border: '1px solid #3a3a3a', color: 'var(--white)' }} />
                <input type="number" min="1" value={globalParams.maxEx} onChange={e => setGlobalParams({...globalParams, maxEx: parseGlobalInt(e.target.value)})} style={{ width: '50%', padding: '8px 14px', borderRadius: 'var(--button-radius)', background: 'var(--bg-secondary)', border: '1px solid #3a3a3a', color: 'var(--white)' }} />
              </div>
            </div>
            <div>
              <label style={{ display: 'block', fontSize: '0.8rem', color: '#8e8e8e', marginBottom: '5px' }}>Iterations (SA)</label>
              <input type="number" step="1000" min="1000" value={globalParams.iterations} onChange={e => setGlobalParams({...globalParams, iterations: parseGlobalInt(e.target.value)})} style={{ width: '100%', padding: '8px 14px', borderRadius: 'var(--button-radius)', background: 'var(--bg-secondary)', border: '1px solid #3a3a3a', color: 'var(--white)' }} />
            </div>
            <div>
              <label style={{ display: 'block', fontSize: '0.8rem', color: '#8e8e8e', marginBottom: '5px' }}>Calibration (Auto-Scale)</label>
              <input type="number" step="100" min="0" max="5000" value={globalParams.calibrationSteps} onChange={e => setGlobalParams({...globalParams, calibrationSteps: parseGlobalInt(e.target.value)})} style={{ width: '100%', padding: '8px 14px', borderRadius: 'var(--button-radius)', background: 'var(--bg-secondary)', border: '1px solid #3a3a3a', color: 'var(--white)' }} title="Number of random programs to calibrate magnitudes. 0 to disable." />
            </div>
          </div>
        </div>

        {/* Volume Distribution (Macro & Micro) */}
        <div className="config-section" style={{ marginBottom: '25px', background: '#262626', padding: '15px', borderRadius: 'var(--card-radius)' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '15px' }}>
            <h3 style={{ fontSize: '1rem', display: 'flex', alignItems: 'center', gap: '8px' }}>
              <Target size={16} /> Volume Distribution (Macro/Micro)
            </h3>
            <span style={{ fontSize: '0.8rem', color: isVolumeValid ? '#30d158' : '#ff453a', fontWeight: 'bold' }}>
              {isVolumeValid ? 'OK' : '% Errors (Sum != 100)'}
            </span>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
            {MACRO_MUSCLES.map(m => {
              const mSum = Object.values(volumeDist.subs[m]).reduce((a, b) => a + b, 0);
              const mValid = mSum === 100;
              const isExpanded = expandedMacro === m;
              return (
                <div key={m} style={{ background: 'var(--bg-secondary)', padding: '10px', borderRadius: 'var(--card-radius)', border: `1px solid ${!mValid ? '#ff453a' : '#3a3a3a'}` }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '10px' }}>
                    <button
                      onClick={() => setExpandedMacro(isExpanded ? null : m)}
                      style={{ background: 'transparent', border: 'none', color: '#007aff', fontWeight: 'bold', cursor: 'pointer', textAlign: 'left', width: '90px', fontSize: '0.9rem' }}
                    >
                      {isExpanded ? '▼' : '▶'} {m}
                    </button>
                    <input
                      type="range" min="0" max="100" step="1"
                      value={volumeDist.macros[m]}
                      onChange={e => handleVolumeChange('macro', m, null, e.target.value)}
                      style={{ flex: '1', accentColor: '#30d158' }}
                    />
                    <span style={{ width: '40px', textAlign: 'right', fontSize: '0.85rem', color: isMacroValid ? 'white' : '#ff453a' }}>
                      {volumeDist.macros[m]}%
                    </span>
                  </div>

                  {isExpanded && (
                    <div style={{ marginTop: '15px', paddingLeft: '15px', borderLeft: '2px solid #3a3a3a', display: 'flex', flexDirection: 'column', gap: '8px' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.8rem', color: '#8e8e8e', marginBottom: '4px' }}>
                        <span>Subgroups ({m})</span>
                        <span style={{ color: mValid ? '#30d158' : '#ff453a' }}>Sum: {mSum}%</span>
                      </div>
                      {MACRO_SUB_MAP[m].map(sub => (
                        <div key={sub} style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                          <label style={{ width: '120px', fontSize: '0.75rem', color: '#d4d4d4', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{sub}</label>
                          <input
                            type="range" min="0" max="100" step="1"
                            value={volumeDist.subs[m][sub]}
                            onChange={e => handleVolumeChange('sub', m, sub, e.target.value)}
                            style={{ flex: '1', accentColor: '#ff9f0a' }}
                          />
                          <span style={{ width: '35px', textAlign: 'right', fontSize: '0.75rem', color: mValid ? 'white' : '#ff453a' }}>
                            {volumeDist.subs[m][sub]}%
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        {/* Multi-Objective Weights */}
        <div className="config-section" style={{ marginBottom: '25px', background: '#262626', padding: '15px', borderRadius: 'var(--card-radius)' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '15px' }}>
            <h3 style={{ fontSize: '1rem', display: 'flex', alignItems: 'center', gap: '8px' }}>
              <Scale size={16} /> Objective Weights (Real Values)
            </h3>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
            {Object.entries(weights).map(([key, val]) => (
              <div key={key} style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                <label style={{ width: '80px', fontSize: '0.85rem', color: '#d4d4d4', textTransform: 'capitalize' }}>w_{key}</label>
                <input type="number" step="0.5" value={val} onChange={e => handleWeightChange(key, e.target.value)} style={{ width: '70px', padding: '6px 12px', borderRadius: 'var(--button-radius)', background: 'var(--bg-secondary)', border: '1px solid #3a3a3a', color: 'var(--white)' }} />
                <div style={{ flex: '1', height: '8px', background: 'var(--bg-secondary)', borderRadius: '4px', overflow: 'hidden' }}>
                  <div style={{ width: `${normalizedWeights[key] * 100}%`, height: '100%', background: '#007aff' }}></div>
                </div>
                <span style={{ width: '50px', fontSize: '0.85rem', textAlign: 'right', color: '#007aff', fontWeight: 'bold' }}>
                  {(normalizedWeights[key] * 100).toFixed(1)}%
                </span>
              </div>
            ))}
          </div>
          <p style={{ fontSize: '0.75rem', color: '#8e8e8e', marginTop: '12px', textAlign: 'center' }}>
            Real numbers are converted to percentages (Sum = 100%) via Softmax function.
          </p>
        </div>

        {/* Target Ratios */}
        <div className="config-section" style={{ marginBottom: '25px', background: '#262626', padding: '15px', borderRadius: 'var(--card-radius)' }}>
          <h3 style={{ fontSize: '1rem', marginBottom: '15px', display: 'flex', alignItems: 'center', gap: '8px' }}>
            <Target size={16} /> Target Efficiency (0-100%)
          </h3>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
            {Object.entries(targets).map(([key, val]) => (
              <div key={key} style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                <label style={{ width: '80px', fontSize: '0.85rem', color: '#d4d4d4', textTransform: 'capitalize' }}>{key} Ratio</label>
                <input type="range" min="0" max="100" step="1" value={val} onChange={e => setTargets(prev => ({...prev, [key]: parseInt(e.target.value)}))} style={{ flex: '1', accentColor: '#ff9f0a' }} />
                <span style={{ width: '40px', fontSize: '0.85rem', textAlign: 'right', color: '#ff9f0a' }}>{val}%</span>
              </div>
            ))}
          </div>
        </div>

        {/* Muscle Target Curves */}
        <div className="config-section" style={{ background: '#262626', padding: '15px', borderRadius: 'var(--card-radius)' }}>
          <h3 style={{ fontSize: '1rem', marginBottom: '15px', display: 'flex', alignItems: 'center', gap: '8px' }}>
            <Sliders size={16} /> Target Curves by Muscle
          </h3>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr', gap: '10px' }}>
            {MACRO_MUSCLES.map(m => (
              <div key={m} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ fontSize: '0.85rem', color: '#d4d4d4' }}>{m}</span>
                <select
                  value={muscleCurves[m]}
                  onChange={e => setMuscleCurves(prev => ({...prev, [m]: e.target.value}))}
                  style={{ background: 'var(--bg-secondary)', color: 'var(--white)', border: '1px solid #3a3a3a', padding: '4px 12px', borderRadius: 'var(--button-radius)', fontSize: '0.8rem', width: '160px' }}
                >
                  {CURVE_OPTIONS.map(opt => (
                    <option key={opt.id} value={opt.id}>{opt.label}</option>
                  ))}
                </select>
              </div>
            ))}
          </div>
        </div>

        <button
          onClick={handleGenerate}
          disabled={isGenerating || !isVolumeValid}
          style={{ marginTop: '20px', width: '100%', padding: '12px', background: (isGenerating || !isVolumeValid) ? '#636363' : '#30d158', color: (isGenerating || !isVolumeValid) ? '#b0b0b0' : 'black', border: 'none', borderRadius: 'var(--button-radius)', fontWeight: 'bold', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '8px', cursor: (isGenerating || !isVolumeValid) ? 'not-allowed' : 'pointer' }}
        >
          {isGenerating ? <Activity size={18} className="spin" /> : <Play size={18} />}
          {isGenerating ? 'Calculating...' : 'Start Solver'}
        </button>

        {error && (
          <div style={{ marginTop: '15px', padding: '10px', background: 'rgba(255, 69, 58, 0.2)', color: '#ff453a', borderRadius: 'var(--card-radius)', fontSize: '0.9rem' }}>
            <strong>Error:</strong> {error}
          </div>
        )}
      </div>

      {/* Right Pane: Markdown Documentation or Result */}
      <div className="docs-pane" style={{ flex: '1', display: 'flex', flexDirection: 'column', padding: '20px', background: 'var(--bg-secondary)', borderRadius: 'var(--card-radius)', border: '1px solid #333' }}>

        <div style={{ display: 'flex', gap: '10px', marginBottom: '20px', borderBottom: '1px solid #333', paddingBottom: '10px' }}>
          <button
            onClick={() => setRightTab('info')}
            style={{ padding: '8px 16px', background: rightTab === 'info' ? '#007aff' : 'transparent', color: rightTab === 'info' ? 'white' : '#8e8e8e', border: 'none', borderRadius: 'var(--button-radius)', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '8px', fontWeight: rightTab === 'info' ? 'bold' : 'normal' }}
          >
            <BookOpen size={18} /> Mathematical Model
          </button>
          <button
            onClick={() => setRightTab('result')}
            disabled={!generatedResult}
            style={{ padding: '8px 16px', background: rightTab === 'result' ? '#30d158' : 'transparent', color: rightTab === 'result' ? 'black' : (generatedResult ? 'white' : '#484848'), border: 'none', borderRadius: 'var(--button-radius)', cursor: generatedResult ? 'pointer' : 'not-allowed', display: 'flex', alignItems: 'center', gap: '8px', fontWeight: rightTab === 'result' ? 'bold' : 'normal' }}
          >
            <Activity size={18} /> Generated Result
          </button>
        </div>

        {rightTab === 'info' && (
          <div className="markdown-content" style={{ flex: '1', overflowY: 'auto', lineHeight: '1.6', fontSize: '0.9rem', color: '#d4d4d4', paddingRight: '10px', paddingBottom: '100px' }}>
            {markdownContent ? (
              <ReactMarkdown
                remarkPlugins={[remarkMath]}
                rehypePlugins={[rehypeKatex]}
                components={{
                  h1: (props) => <h1 style={{fontSize: '1.5rem', color: 'var(--white)', marginBottom: '15px'}} {...props} />,
                  h2: (props) => <h2 style={{fontSize: '1.2rem', color: '#007aff', marginTop: '20px', marginBottom: '10px'}} {...props} />,
                  h3: (props) => <h3 style={{fontSize: '1.0rem', color: '#ff9f0a', marginTop: '15px', marginBottom: '10px'}} {...props} />,
                  p: (props) => <p style={{marginBottom: '10px'}} {...props} />,
                  ul: (props) => <ul style={{marginLeft: '20px', marginBottom: '15px'}} {...props} />,
                  li: (props) => <li style={{marginBottom: '5px'}} {...props} />,
                  blockquote: (props) => <blockquote style={{borderLeft: '4px solid #007aff', margin: '10px 0', background: 'rgba(0, 122, 255, 0.1)', padding: '10px'}} {...props} />
                }}
              >
                {markdownContent}
              </ReactMarkdown>
            ) : (
              <p>Loading documentation...</p>
            )}
          </div>
        )}

        {rightTab === 'result' && generatedResult && (
          <div style={{ flex: '1', overflowY: 'auto', display: 'flex', flexDirection: 'column', paddingRight: '10px' }}>
            <h3 style={{ color: '#30d158', marginBottom: '20px', fontSize: '1.4rem' }}>
              Optimized Program (Cost: {generatedResult.final_cost.toFixed(2)})
            </h3>

            <div style={{ display: 'flex', overflowX: 'auto', gap: '20px', paddingBottom: '20px' }}>
              {generatedResult.days.map((day, dIdx) => (
                <div key={dIdx} style={{ minWidth: '320px', flex: '0 0 auto', display: 'flex', flexDirection: 'column' }}>
                  <h4 style={{ color: '#007aff', marginBottom: '15px', fontSize: '1.2rem', borderBottom: '2px solid #3a3a3a', paddingBottom: '10px' }}>Day {dIdx + 1}</h4>
                  {day.map((ex, exIdx) => (
                    <div key={exIdx} style={{ background: 'var(--bg-secondary)', border: '1px solid #3a3a3a', borderRadius: 'var(--card-radius)', padding: '15px', marginBottom: '15px' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                        <strong style={{ color: 'var(--white)', fontSize: '1.1rem' }}>{ex.exercise}</strong>
                        <span style={{ fontSize: '0.75rem', color: '#8e8e8e', border: '1px solid #3a3a3a', padding: '2px 8px', borderRadius: 'var(--button-radius)' }}>Info</span>
                      </div>
                      <div style={{ display: 'flex', gap: '8px', marginTop: '10px', flexWrap: 'wrap' }}>
                        <span style={{ border: '1px solid rgba(88, 86, 214, 0.4)', color: '#8281d9', background: 'rgba(88, 86, 214, 0.1)', padding: '4px 10px', borderRadius: 'var(--button-radius)', fontSize: '0.75rem' }}>{ex.muscles}</span>
                        <span style={{ border: '1px solid rgba(255, 255, 255, 0.2)', color: '#d4d4d4', background: 'rgba(255, 255, 255, 0.05)', padding: '4px 10px', borderRadius: 'var(--button-radius)', fontSize: '0.75rem' }}>{ex.rest} rest</span>
                      </div>
                      <div style={{ marginTop: '15px', border: '1px solid #3a3a3a', borderRadius: 'var(--card-radius)', padding: '12px', background: '#262626' }}>
                        <div style={{ textAlign: 'center', color: '#8e8e8e', fontSize: '0.8rem', marginBottom: '8px' }}>Volume & RPE</div>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                          {ex.sets.map((s, i) => (
                            <div key={i} style={{ display: 'flex', justifyContent: 'center', gap: '15px', padding: '4px 0', borderBottom: i < ex.sets.length - 1 ? '1px dashed #3a3a3a' : 'none' }}>
                               <span style={{ fontSize: '1rem', color: '#30d158', fontWeight: 'bold' }}>x {s.base_reps}{s.partial_reps > 0 ? '+'+s.partial_reps : ''}</span>
                               <span style={{ fontSize: '1rem', color: '#8e8e8e' }}>@{s.rpe}</span>
                            </div>
                          ))}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              ))}
            </div>

            <button
              onClick={handleSaveProgram}
              style={{ marginTop: 'auto', width: '100%', padding: '15px', background: '#007aff', color: 'var(--white)', border: 'none', borderRadius: 'var(--button-radius)', fontSize: '1.1rem', fontWeight: 'bold', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '10px', cursor: 'pointer' }}
            >
              <Save size={20} /> Save Program to Logbook
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
