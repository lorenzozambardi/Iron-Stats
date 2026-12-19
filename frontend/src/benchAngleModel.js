/**
 * Continuous Biomechanical Functional for Smith Machine Bench Press across
 * integer bench inclination angles theta in [-30°, 90°].
 *
 * Grounded in electromyographic, hypertrophy, strength-ratio, and cadaveric
 * glenohumeral moment-arm literature:
 * - Rodríguez-Ridao et al. (2020), IJERPH: 0°, 15°, 30°, 45°, 60° EMG & 1RM
 * - Lauver, Cayot & Scheuermann (2016), EJSS: -15°, 0°, 30°, 45° phase-resolved EMG
 * - Trebs, Brandenburg & Pitney (2010), JSCR: 0°, 28°, 44°, 56° guided chest press EMG
 * - Coratella et al. (2020, 2022): -15°, 0°, 45° & overhead press excitation
 * - Barnett, Kippers & Turner (1995), JSCR: -18°, 0°, 40°, 90° pressing EMG
 * - Chaves et al. (2020), IJSM: horizontal vs incline upper-pectoral hypertrophy
 * - Schick et al. (2010), JSCR: Smith machine medial/lateral deltoid stabilization
 * - Lacerda et al. (2020): ROM peak timing (pec/delt ~24% vs triceps ~50%)
 * - Ackland et al. (2008) & Hik & Ackland (2019), J Anat: sub-regional moment arms
 *
 * Strictly mirrors `python_research/analyzer/bench_angle.py`.
 */

export const SM_BENCH_ANGLE_MODEL = 'sm_bench';
export const SM_BENCH_MIN_ANGLE = -30;
export const SM_BENCH_MAX_ANGLE = 90;
export const SM_BENCH_DEFAULT_ANGLE = 0;
export const SM_BENCH_SOLVER_ANGLES = [-15, 0, 15, 30, 45, 60, 80];

export const LEGACY_SM_BENCH_NAMES = new Set([
  'flat sm bench',
  '20 sm bench',
  '30 sm press',
  '32 sm bench',
  '38 sm bench',
  '42 sm bench',
  '45 sm bench',
]);

function clamp(value, lo, hi) {
  return Math.max(lo, Math.min(hi, value));
}

function smoothstep(edge0, edge1, x) {
  if (edge0 === edge1) return x >= edge1 ? 1.0 : 0.0;
  const t = clamp((x - edge0) / (edge1 - edge0), 0.0, 1.0);
  return t * t * (3.0 - 2.0 * t);
}

function roundHalfUp(value, decimals) {
  const factor = 10 ** decimals;
  return Math.floor(value * factor + 0.5 + 1e-12) / factor;
}

/**
 * Clamps and rounds any numeric bench angle to an integer in [-30, 90].
 */
export function normalizeBenchAngle(rawAngle, fallback = SM_BENCH_DEFAULT_ANGLE) {
  const num = Number(rawAngle);
  if (!Number.isFinite(num)) return clamp(Math.round(fallback), SM_BENCH_MIN_ANGLE, SM_BENCH_MAX_ANGLE);
  return clamp(Math.round(num), SM_BENCH_MIN_ANGLE, SM_BENCH_MAX_ANGLE);
}

/**
 * Canonical exercise name for a Smith Machine bench angle.
 * 0° -> "Flat SM Bench", otherwise "<angle> SM Bench" (e.g. "27 SM Bench", "-15 SM Bench").
 */
export function formatSmBenchName(angleDeg) {
  const angle = normalizeBenchAngle(angleDeg);
  return angle === 0 ? 'Flat SM Bench' : `${angle} SM Bench`;
}

/**
 * Biomechanical zone label for UI display.
 */
export function getBenchAngleZoneLabel(angleDeg) {
  const angle = normalizeBenchAngle(angleDeg);
  if (angle < 0) return 'Decline';
  if (angle === 0) return 'Flat';
  if (angle <= 24) return 'Low Incline';
  if (angle <= 42) return 'Upper Chest Peak';
  if (angle <= 59) return 'High Incline';
  if (angle <= 74) return 'Steep Incline';
  return 'Overhead Press';
}

/**
 * Evaluates the continuous Smith Machine Bench functional at an integer angle in [-30, 90].
 * Returns `{ angle, fatigue, load_coeff, muscles_distr }` with partition-of-unity magnitudes
 * and strictly monotone Bezier curves (0 <= x0 < x1 < x2 < x3 <= 1, y in [0, 1]).
 */
export function evaluateSmBenchFunctional(angleDeg) {
  const angle = normalizeBenchAngle(angleDeg);
  const theta = angle;

  // 1. Unnormalized regional muscle recruitment weights w_m(theta)
  // Costal Head: maximal in decline, 0.13 at 0°, 0.05 at 20°, vanishes by 29°
  let wCostal;
  if (theta >= 29.0) {
    wCostal = 0.0;
  } else if (theta <= 0.0) {
    const sDecExp = (1.0 - Math.exp(theta / 18.0)) / (1.0 - Math.exp(-30.0 / 18.0));
    wCostal = 0.130 + 0.145 * sDecExp;
  } else {
    const u = theta / 29.0;
    wCostal = 0.130 * ((1.0 - u) ** 0.90) * (1.0 + 0.15 * u);
  }

  // Sternal Head: peaks near flat (0.44), monotonic logistic decrease through incline,
  // smoothly gated to 0 by 78° as fibers become humeral depressors.
  const sternalCore = 0.470 / (1.0 + Math.exp((theta - 34.0) / 13.0));
  const sternalDecline = 1.0 - 0.16 * smoothstep(0.0, -30.0, theta);
  const sternalGate = 1.0 - smoothstep(64.0, 78.0, theta);
  const wSternal = sternalCore * sternalDecline * sternalGate;

  // Clavicular Head: asymmetric unimodal bell peaking at 35° (~0.36), dropping sharply by 60°
  // and converging to overhead press baseline (~0.10 at 85°).
  const peakClav = 35.0;
  let wClav;
  if (theta <= peakClav) {
    wClav = 0.068 + 0.296 * Math.exp(-0.5 * (((theta - peakClav) / 14.2) ** 2));
  } else {
    wClav = 0.062 + 0.302 * Math.exp(-0.5 * (((theta - peakClav) / 24.0) ** 2));
  }
  wClav *= (1.0 - 0.68 * smoothstep(0.0, -30.0, theta));

  // Anterior Deltoid: lowest in decline, ~0.12 at flat, smooth logistic takeover above 35°
  // saturating around 0.48–0.49 in overhead press (80°–90°).
  const adDecFlat = 0.065 + 0.055 * smoothstep(-30.0, 0.0, theta);
  const adRamp = (0.390 / (1.0 + Math.exp(-(theta - 47.5) / 11.2)))
    - (0.390 / (1.0 + Math.exp(47.5 / 11.2)));
  const wAntDelt = Math.max(0.05, adDecFlat + Math.max(0.0, adRamp));

  // Lateral Deltoid: suppressed on Smith rails <= 45°, recruited in scapular/coronal elevation > 45°
  const wLatDelt = 0.178 * (smoothstep(45.0, 90.0, theta) ** 1.1);

  // Triceps Brachii: Lateral & Medial steady across 0..50°, gently higher overhead;
  // Long Head shows biarticular U-shape (decline synergy -> incline antagonism -> overhead stretch).
  const sOh = smoothstep(45.0, 85.0, theta);
  const wTriLat = 0.090 + 0.010 * sOh;
  const wTriMed = 0.086 + 0.014 * sOh;
  const wTriLong = 0.040
    + 0.012 * smoothstep(0.0, -30.0, theta)
    + 0.020 * smoothstep(50.0, 85.0, theta);

  const rawWeights = [
    ['Costal Head', wCostal],
    ['Sternal Head', wSternal],
    ['Clavicular Head', wClav],
    ['Anterior Deltoid', wAntDelt],
    ['Lateral Deltoid', wLatDelt],
    ['Lateral Head', wTriLat],
    ['Medial Head', wTriMed],
    ['Long Head', wTriLong],
  ];

  // Prune negligible (< 0.5%) muscles and normalize to exact partition of unity
  const activeEntries = rawWeights.filter(([, w]) => w >= 0.005);
  const totalWeight = activeEntries.reduce((sum, [, w]) => sum + w, 0.0);
  const mags = new Map(activeEntries.map(([name, w]) => [name, w / totalWeight]));

  // 2. Continuous Bezier control-point functionals P_{0..3,m}(theta)
  const sDec = smoothstep(0.0, -30.0, theta);
  const sInc0To45 = smoothstep(0.0, 45.0, theta);
  const sClavOpt = Math.exp(-0.5 * (((theta - 34.0) / 18.0) ** 2));

  const curvesByName = new Map();

  if (mags.has('Costal Head')) {
    const sC = smoothstep(0.0, 25.0, theta);
    curvesByName.set('Costal Head', {
      x0: 0.0,
      y0: roundHalfUp(0.94 + 0.03 * sDec - 0.03 * sC, 3),
      x1: roundHalfUp(0.27 + 0.02 * sDec - 0.02 * sC, 3),
      y1: roundHalfUp(0.98 + 0.02 * sDec - 0.04 * sC, 3),
      x2: roundHalfUp(0.59 + 0.03 * sDec - 0.02 * sC, 3),
      y2: roundHalfUp(0.44 + 0.06 * sDec - 0.05 * sC, 3),
      x3: roundHalfUp(0.89 + 0.04 * sDec - 0.02 * sC, 3),
      y3: 0.0,
      magnitude: mags.get('Costal Head'),
    });
  }

  if (mags.has('Sternal Head')) {
    const sStRet = smoothstep(32.0, 75.0, theta);
    curvesByName.set('Sternal Head', {
      x0: 0.0,
      y0: roundHalfUp(0.90 + 0.02 * sDec - 0.05 * sInc0To45 - 0.06 * sStRet, 3),
      x1: roundHalfUp(0.31 - 0.03 * sInc0To45 - 0.02 * sStRet, 3),
      y1: roundHalfUp(1.00 - 0.06 * sInc0To45 - 0.08 * sStRet, 3),
      x2: roundHalfUp(0.65 - 0.05 * sInc0To45 - 0.06 * sStRet, 3),
      y2: roundHalfUp(0.52 + 0.02 * sDec - 0.08 * sInc0To45 - 0.10 * sStRet, 3),
      x3: roundHalfUp(1.00 - 0.22 * sStRet, 3),
      y3: roundHalfUp(
        Math.max(0.0, 0.16 * (1.0 - 0.19 * smoothstep(0.0, 32.0, theta)) * (1.0 - smoothstep(32.0, 46.0, theta))),
        3
      ),
      magnitude: mags.get('Sternal Head'),
    });
  }

  if (mags.has('Clavicular Head')) {
    const sClOh = smoothstep(42.0, 85.0, theta);
    curvesByName.set('Clavicular Head', {
      x0: 0.0,
      y0: roundHalfUp(0.86 - 0.04 * sDec + 0.05 * sClavOpt + 0.10 * sClOh, 3),
      x1: roundHalfUp(0.32 - 0.04 * sClOh, 3),
      y1: roundHalfUp(Math.min(1.0, 0.96 - 0.04 * sDec + 0.04 * sClavOpt - 0.08 * sClOh), 3),
      x2: roundHalfUp(0.66 - 0.10 * sClOh, 3),
      y2: roundHalfUp(0.52 - 0.06 * sDec + 0.05 * sClavOpt - 0.16 * sClOh, 3),
      x3: roundHalfUp(1.00 - 0.16 * sClOh, 3),
      y3: roundHalfUp(
        Math.max(0.0, (0.15 - 0.03 * sDec + 0.03 * sClavOpt) * (1.0 - smoothstep(42.0, 78.0, theta))),
        3
      ),
      magnitude: mags.get('Clavicular Head'),
    });
  }

  if (mags.has('Anterior Deltoid')) {
    const sAdOh = smoothstep(42.0, 85.0, theta);
    curvesByName.set('Anterior Deltoid', {
      x0: 0.0,
      y0: roundHalfUp(0.82 - 0.04 * sDec + 0.06 * sInc0To45 - 0.02 * sAdOh, 3),
      x1: roundHalfUp(0.34 - 0.02 * sAdOh, 3),
      y1: roundHalfUp(Math.min(1.0, 0.96 - 0.04 * sDec + 0.04 * smoothstep(0.0, 32.0, theta)), 3),
      x2: roundHalfUp(0.67 - 0.01 * sAdOh, 3),
      y2: roundHalfUp(0.58 - 0.06 * sDec + 0.06 * sInc0To45 + 0.06 * sAdOh, 3),
      x3: 1.0,
      y3: roundHalfUp(0.20 - 0.04 * sDec + 0.05 * sInc0To45 + 0.01 * sAdOh, 3),
      magnitude: mags.get('Anterior Deltoid'),
    });
  }

  if (mags.has('Lateral Deltoid')) {
    const sLd = smoothstep(45.0, 85.0, theta);
    curvesByName.set('Lateral Deltoid', {
      x0: 0.0,
      y0: roundHalfUp(0.54 + 0.06 * sLd, 3),
      x1: 0.36,
      y1: 1.0,
      x2: 0.68,
      y2: roundHalfUp(0.84 + 0.06 * sLd, 3),
      x3: 1.0,
      y3: roundHalfUp(0.36 + 0.06 * sLd, 3),
      magnitude: mags.get('Lateral Deltoid'),
    });
  }

  if (mags.has('Lateral Head')) {
    const sInc20To45 = smoothstep(20.0, 45.0, theta);
    curvesByName.set('Lateral Head', {
      x0: 0.0,
      y0: roundHalfUp(0.42 + 0.02 * sDec - 0.06 * sInc0To45, 3),
      x1: roundHalfUp(0.37 - 0.01 * sOh, 3),
      y1: roundHalfUp(0.78 - 0.02 * sInc20To45 + 0.02 * sOh, 3),
      x2: 0.72,
      y2: 1.0,
      x3: 1.0,
      y3: roundHalfUp(0.78 - 0.02 * sInc20To45, 3),
      magnitude: mags.get('Lateral Head'),
    });
  }

  if (mags.has('Medial Head')) {
    curvesByName.set('Medial Head', {
      x0: 0.0,
      y0: roundHalfUp(0.45 + 0.02 * sDec - 0.05 * sInc0To45, 3),
      x1: roundHalfUp(0.37 - 0.01 * sOh, 3),
      y1: roundHalfUp(0.78 - 0.03 * sInc0To45 + 0.01 * sOh, 3),
      x2: 0.72,
      y2: 0.98,
      x3: 1.0,
      y3: roundHalfUp(0.82 - 0.02 * smoothstep(30.0, 85.0, theta), 3),
      magnitude: mags.get('Medial Head'),
    });
  }

  if (mags.has('Long Head')) {
    const sLhOh = smoothstep(45.0, 85.0, theta);
    curvesByName.set('Long Head', {
      x0: 0.0,
      y0: roundHalfUp(0.42 + 0.03 * sDec - 0.06 * sInc0To45 + 0.08 * sLhOh, 3),
      x1: roundHalfUp(0.36 - 0.01 * sLhOh, 3),
      y1: roundHalfUp(0.76 + 0.02 * sDec - 0.04 * sInc0To45 + 0.10 * sLhOh, 3),
      x2: roundHalfUp(0.70 - 0.02 * sInc0To45 + 0.02 * sLhOh, 3),
      y2: roundHalfUp(0.92 + 0.02 * sDec - 0.04 * sInc0To45 + 0.08 * sLhOh, 3),
      x3: 1.0,
      y3: roundHalfUp(0.62 + 0.03 * sDec - 0.09 * sInc0To45 + 0.11 * sLhOh, 3),
      magnitude: mags.get('Long Head'),
    });
  }

  // Order muscles descending by magnitude (tie-break by anatomical order)
  const orderedMuscles = {};
  const sortedEntries = Array.from(curvesByName.entries()).sort((a, b) => b[1].magnitude - a[1].magnitude);
  for (const [mName, prof] of sortedEntries) {
    orderedMuscles[mName] = prof;
  }

  // 3. Systemic fatigue & load_coeff functionals
  const fatigue = roundHalfUp(
    6.6 + 0.15 * sDec - 0.70 * (smoothstep(0.0, 80.0, theta) ** 0.78),
    2
  );
  const load_coeff = roundHalfUp(
    0.50 - 0.04 * sDec + 0.20 * (smoothstep(0.0, 85.0, theta) ** 0.75),
    3
  );

  return {
    angle,
    fatigue,
    load_coeff,
    muscles_distr: orderedMuscles,
  };
}

/**
 * Builds a complete Exercise object for an integer Smith Machine Bench angle,
 * inheriting machine-specific fields (`load_multiplier`, `load_offset`) from
 * a base `SM Bench` template if provided.
 */
export function buildSmBenchExercise(angleDeg, baseExercise = null, customName = null) {
  const angle = normalizeBenchAngle(angleDeg);
  const evaluated = evaluateSmBenchFunctional(angle);
  const loadMultiplier = baseExercise && Number.isFinite(Number(baseExercise.load_multiplier)) && Number(baseExercise.load_multiplier) > 0
    ? Number(baseExercise.load_multiplier)
    : 2;
  const loadOffset = baseExercise && Number.isFinite(Number(baseExercise.load_offset))
    ? Number(baseExercise.load_offset)
    : 20;
  return {
    name: customName || formatSmBenchName(angle),
    angle_model: SM_BENCH_ANGLE_MODEL,
    angle,
    default_angle: baseExercise?.default_angle ?? SM_BENCH_DEFAULT_ANGLE,
    min_angle: SM_BENCH_MIN_ANGLE,
    max_angle: SM_BENCH_MAX_ANGLE,
    muscles_distr: evaluated.muscles_distr,
    fatigue: evaluated.fatigue,
    load_coeff: evaluated.load_coeff,
    load_multiplier: loadMultiplier,
    load_offset: loadOffset,
    is_isolation: false,
  };
}

/**
 * Finds the base parametric SM Bench template inside an exercises database, if present.
 */
export function findBaseSmBenchExercise(exercises) {
  if (!Array.isArray(exercises)) return null;
  const explicit = exercises.find(
    (ex) => ex && (ex.angle_model === SM_BENCH_ANGLE_MODEL || ex.name?.toLowerCase() === 'sm bench')
  );
  if (explicit) return explicit;
  return exercises.find((ex) => ex && LEGACY_SM_BENCH_NAMES.has(ex.name?.toLowerCase() || '')) || null;
}

const NOISE_STRIP_RE = /(?:\b\d+s\b|\b\d+'\d*"|\b\d+"|\b(?:ultime|mezze|reps?|fermo|su|forzato|forzate|cheattate|dds|ds|macch|fullrom|cluster|set|bw|focus|contrazione|last|half|pause|down|up|cheated|machine|contraction)\b|(?<!\p{L})giù(?!\p{L}))/giu;

// Pattern A: angle before SM/Smith/MP keyword (e.g., "27 SM Bench", "30° SM Press", "-15 SM", "45 Smith Bench", "30 Incline SM Bench")
const RE_ANGLE_BEFORE_SM = /(?:^|[^a-z0-9-])(-?\d{1,2})\s*°?\s*(?:(?:incline|inclinata|incl\.?|decline|declinata)\s+)?(?:sm\s*(?:(?:incline|inclinata|incl\.?|decline|declinata)\s+)?(?:bench|press)?|smith\s*(?:(?:incline|inclinata|incl\.?|decline|declinata)\s+)?(?:bench|press)?|mp\s*(?:bench|press)?)(?:$|[^a-z0-9])/i;
// Pattern B: SM/Smith/Spinte MP keyword before angle (e.g., "SM Bench 27", "SM20", "SM 15", "SM Press 30", "Spinte mp 30°", "SM Incline 35")
const RE_SM_BEFORE_ANGLE = /(?:^|[^a-z0-9])(?:(?:spinte|panca)\s+(?:mp|sm|smith)|(?:sm|smith)\s*(?:(?:incline|inclinata|incl\.?|decline|declinata)\s+)?(?:bench|press)?(?:\s+(?:incline|inclinata|incl\.?|decline|declinata))?)\s*(-?\d{1,2})\s*°?(?:$|[^a-z0-9])/i;
// Pattern C: named flat SM bench/press (0°)
const RE_FLAT_SM = /(?:^|[^a-z0-9])(?:flat\s+(?:sm|smith)\s*(?:bench|press)?|(?:sm|smith)\s*(?:bench|press)?\s*(?:flat|piana)|panca\s+piana\s+(?:sm|smith|mp))(?:$|[^a-z0-9])/i;
// Pattern D: named decline SM bench/press (-15°)
const RE_DECLINE_SM = /(?:^|[^a-z0-9])(?:decline\s+(?:sm|smith)\s*(?:bench|press)?|(?:sm|smith)\s*(?:bench|press)?\s*(?:decline|declinata)|panca\s+declinata\s+(?:sm|smith|mp))(?:$|[^a-z0-9])/i;
// Pattern E: bare "SM Bench" / "SM Press" / "Smith Bench" / "Smith Press"
const RE_BARE_SM = /^(?:sm|smith)\s*(?:bench|press)$/i;

/**
 * Parses an integer bench inclination angle from a raw exercise header/name if it
 * refers to a Smith Machine Bench / Press exercise. Returns integer angle in [-30, 90]
 * or `null` if the string does not refer to an SM Bench exercise.
 */
export function parseSmBenchAngle(rawName, defaultAngle = SM_BENCH_DEFAULT_ANGLE) {
  if (typeof rawName !== 'string') return null;
  const namePart = rawName.split('|')[0].trim();
  if (!namePart) return null;

  const cleaned = namePart
    .replace(NOISE_STRIP_RE, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return null;

  // Reject explicit non-SM-bench exercises (Barbell/DB/Squat/Row/RDL/Calf/Pushdown/Flies/Curl/etc.)
  if (/\b(?:barbell|bil|db|manubri|pushdown|triceps|tricipiti|flies|croci|curl|squat|rdl|deadlift|stacco|row|rematore|calf|polpacci|pressa|leg|pulldown|pulley|lat)\b/i.test(cleaned)) {
    return null;
  }

  let match = cleaned.match(RE_ANGLE_BEFORE_SM);
  if (match) {
    return normalizeBenchAngle(parseInt(match[1], 10));
  }

  match = cleaned.match(RE_SM_BEFORE_ANGLE);
  if (match) {
    return normalizeBenchAngle(parseInt(match[1], 10));
  }

  if (RE_FLAT_SM.test(cleaned)) {
    return 0;
  }

  if (RE_DECLINE_SM.test(cleaned)) {
    return -15;
  }

  if (RE_BARE_SM.test(cleaned)) {
    return normalizeBenchAngle(defaultAngle);
  }

  return null;
}

/**
 * Returns true if the given exercise object or name represents an SM Bench exercise.
 */
export function isSmBenchExercise(exOrName) {
  if (!exOrName) return false;
  if (typeof exOrName === 'string') {
    return parseSmBenchAngle(exOrName) !== null;
  }
  return exOrName.angle_model === SM_BENCH_ANGLE_MODEL
    || parseSmBenchAngle(exOrName.name) !== null;
}

/**
 * Expands any parametric `angle_model === 'sm_bench'` exercise in a solver DB into
 * representative discrete bench angles while keeping all other exercises untouched.
 */
export function expandParametricExercisesForSolver(db) {
  if (!Array.isArray(db)) return [];
  const expanded = [];
  for (const ex of db) {
    if (ex && ex.angle_model === SM_BENCH_ANGLE_MODEL && ex.name?.toLowerCase() === 'sm bench') {
      for (const ang of SM_BENCH_SOLVER_ANGLES) {
        expanded.push(buildSmBenchExercise(ang, ex));
      }
    } else {
      expanded.push(ex);
    }
  }
  return expanded;
}

/**
 * Migrates a legacy saved exercise database (e.g., older `exercises_v6.json`) that
 * still contains the 6 static SM Bench / 30 SM Press entries into the single unified
 * parametric `SM Bench` entry while preserving any user-customized `load_multiplier`
 * and `load_offset` and leaving all non-SM exercises untouched.
 * No-op if a parametric `SM Bench` entry is already present.
 */
export function migrateLegacySmBenchExercises(exercises) {
  if (!Array.isArray(exercises) || exercises.length === 0) return exercises;
  const hasParametric = exercises.some(
    (ex) => ex && (ex.angle_model === SM_BENCH_ANGLE_MODEL || ex.name?.toLowerCase() === 'sm bench')
  );
  if (hasParametric) return exercises;

  const firstLegacyIdx = exercises.findIndex(
    (ex) => ex && LEGACY_SM_BENCH_NAMES.has(ex.name?.toLowerCase() || '')
  );
  if (firstLegacyIdx === -1) return exercises;

  const template = exercises[firstLegacyIdx];
  const unifiedSmBench = buildSmBenchExercise(SM_BENCH_DEFAULT_ANGLE, template, 'SM Bench');
  delete unifiedSmBench.angle;

  const result = [];
  let inserted = false;
  for (const ex of exercises) {
    if (ex && LEGACY_SM_BENCH_NAMES.has(ex.name?.toLowerCase() || '')) {
      if (!inserted) {
        result.push(unifiedSmBench);
        inserted = true;
      }
      continue;
    }
    result.push(ex);
  }
  return result;
}

/**
 * Converts float magnitudes (summing to ~1.0) into integer percentages summing to 100
 * via Largest Remainder Method (Hamilton's method).
 */
export function musclesDistrToFormMuscles(musclesDistr) {
  const entries = Object.entries(musclesDistr || {});
  if (entries.length === 0) return [];
  const rawPcts = entries.map(([, p]) => (typeof p === 'number' ? p : (p.magnitude || 0)) * 100);
  const floored = rawPcts.map((v) => Math.floor(v));
  const sumRaw = rawPcts.reduce((a, b) => a + b, 0);
  if (Math.abs(sumRaw - 100) < 0.5) {
    const rem = 100 - floored.reduce((a, b) => a + b, 0);
    const order = rawPcts
      .map((v, idx) => ({ idx, frac: v - floored[idx] }))
      .sort((a, b) => b.frac - a.frac);
    for (let i = 0; i < rem && i < order.length; i++) {
      floored[order[i].idx] += 1;
    }
  }
  return entries.map(([m, p], idx) => ({
    name: m,
    percentage: Math.abs(sumRaw - 100) < 0.5 ? floored[idx] : Math.round(rawPcts[idx]),
    x0: typeof p === 'number' ? 0.0 : (p.x0 ?? 0.0),
    y0: typeof p === 'number' ? 1.0 : (p.y0 ?? 1.0),
    x1: typeof p === 'number' ? 0.33 : (p.x1 ?? 0.33),
    y1: typeof p === 'number' ? 1.0 : (p.y1 ?? 1.0),
    x2: typeof p === 'number' ? 0.66 : (p.x2 ?? 0.66),
    y2: typeof p === 'number' ? 1.0 : (p.y2 ?? 1.0),
    x3: typeof p === 'number' ? 1.0 : (p.x3 ?? 1.0),
    y3: typeof p === 'number' ? 1.0 : (p.y3 ?? 1.0),
  }));
}
