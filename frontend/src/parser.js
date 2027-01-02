import { bezierArea, bezierPartialFraction } from './components/helpers';
import {
  SM_BENCH_DEFAULT_ANGLE,
  buildSmBenchExercise,
  findBaseSmBenchExercise,
  parseSmBenchAngle,
} from './benchAngleModel';

const COEFF_ASSISTED = 0.5;
const COEFF_PARTIAL = 0.33;

// Two-compartment neuromuscular fatigue model (v2) constants (parity with Python constants.py)
export const FATIGUE_RIR_DECAY = 0.45;
export const FATIGUE_TUT_REF = 3.0;
export const FATIGUE_TUT_EXP = 0.30;
export const FATIGUE_SYS_EXP = 2.2;
export const FATIGUE_SYS_SCALE = 12.0;
export const FATIGUE_LOC_SCALE = 10.0;
export const FATIGUE_MET_FLOOR = 0.06;
export const FATIGUE_BETA_ASS_SYS = 1.15;
export const FATIGUE_BETA_ASS_LOC = 1.25;
export const FATIGUE_BETA_PART_SYS = 0.25;
export const FATIGUE_BETA_PART_LOC = 0.55;
export const FATIGUE_REST_AMP = 0.45;
export const FATIGUE_REST_TAU = 60.0;
export const FATIGUE_SET_ACC = 0.06;
export const FATIGUE_STRETCH_WEIGHT = 0.40;
export const FATIGUE_ISO_BONUS = 0.10;
export const UNILATERAL_SYS_FATIGUE_MULT = 1.25;

/**
 * Return `[stimMult, workMult, sysMult]` for a single logged set (parity with Python metrics.py).
 * - Bilateral (not unilateral, no side): `[1, 1, 1]`
 * - Unilateral symmetric (unilateral, no side): `[1, 2, 1.25]`
 * - Single-limb asymmetric (`L` or `R`): `[0.5, 1, 0.625]` (exact conservation: `10L + 10R === 10 (U)`).
 */
export function getSetMultipliers(isUnilateral, side) {
  if (side === 'L' || side === 'R') {
    return [0.5, 1.0, UNILATERAL_SYS_FATIGUE_MULT * 0.5];
  }
  if (isUnilateral) {
    return [1.0, 2.0, UNILATERAL_SYS_FATIGUE_MULT];
  }
  return [1.0, 1.0, 1.0];
}

export function isDatesHeader(line) {
  return typeof line === 'string' && /^dates:\s*$/i.test(line.trim());
}

/**
 * Parses DD-MM-YYYY, DD/MM/YYYY, or YYYY-MM-DD into ISO YYYY-MM-DD.
 * Returns null for invalid dates or '-' placeholder.
 */
const DATE_DMY_RE = /^(\d{2})[-/](\d{2})[-/](\d{4})$/;
const DATE_YMD_RE = /^(\d{4})[-/](\d{2})[-/](\d{2})$/;
const SKIP_LINE_RE = /^skip$/i;
const CLEAN_NAME_REGEX = /(?:\b\d+s\b|\b\d+'\d*"|\b\d+"|\b(?:ultime|mezze|reps?|fermo|su|cheattate|dds|ds|macch|fullrom|cluster|set|bw|focus|contrazione|last|half|pause|down|up|cheated|machine|contraction)\b|(?<!\p{L})giù(?!\p{L}))/giu;
const exerciseLookupCache = new WeakMap();
const stretchFractionCache = new WeakMap();

const getExerciseLookupMaps = (exercises) => {
  let cached = exerciseLookupCache.get(exercises);
  if (cached) return cached;
  const byLowerName = new Map();
  const byExactName = new Map();
  for (let i = 0; i < exercises.length; i++) {
    const ex = exercises[i];
    if (!ex || typeof ex.name !== 'string') continue;
    if (!byExactName.has(ex.name)) byExactName.set(ex.name, ex);
    const lower = ex.name.toLowerCase();
    if (!byLowerName.has(lower)) byLowerName.set(lower, ex);
  }
  cached = { byLowerName, byExactName };
  exerciseLookupCache.set(exercises, cached);
  return cached;
};

export function isSkipLine(line) {
  if (typeof line !== 'string') return false;
  const code = line.split('--')[0].trim();
  return code.length > 0 && SKIP_LINE_RE.test(code);
}

export function parseDateTokenToISO(raw) {
  if (typeof raw !== 'string') return null;
  const s = raw.split('--')[0].trim();
  if (s.length < 10 || s.length > 10) return null;

  let y;
  let m;
  let d;
  const dmy = s.match(DATE_DMY_RE);
  const ymd = dmy ? null : s.match(DATE_YMD_RE);
  if (dmy) {
    d = parseInt(dmy[1], 10);
    m = parseInt(dmy[2], 10);
    y = parseInt(dmy[3], 10);
  } else if (ymd) {
    y = parseInt(ymd[1], 10);
    m = parseInt(ymd[2], 10);
    d = parseInt(ymd[3], 10);
  } else {
    return null;
  }

  if (m < 1 || m > 12 || d < 1 || d > 31 || y < 1900 || y > 2150) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) {
    return null;
  }
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

export function isDateLine(line) {
  if (typeof line !== 'string') return false;
  const s = line.split('--')[0].trim();
  if (!s) return false;
  if (s === '-') return true;
  return parseDateTokenToISO(s) !== null;
}

export function isDatesBlockLine(line) {
  return isDateLine(line) || isSkipLine(line);
}

export const MUSCLES = {
  // --- Chest ---
  "Clavicular Head": "Chest", "Sternal Head": "Chest", "Costal Head": "Chest",
  "Pectoralis Minor": "Chest", "Pectoralis Major": "Chest", "Serratus Anterior": "Chest",
  "Lower Pectoralis": "Chest",

  // --- Back ---
  "Latissimus Dorsi": "Back", "Latissimus Dorsi Iliac": "Back", "Latissimus Dorsi Lumbar": "Back",
  "Latissimus Dorsi Thoracic": "Back", "Teres Major": "Back", "Upper Trapezius": "Back",
  "Mid Trapezius": "Back", "Lower Trapezius": "Back", "Rhomboids": "Back", "Erectors": "Back",
  "Erector Spinae": "Back", "Upper and Mid Trapezius": "Back", "Lower Trapezius and Rhomboids": "Back",

  // --- Shoulders ---
  "Anterior Deltoid": "Shoulders", "Lateral Deltoid": "Shoulders", "Posterior Deltoid": "Shoulders",
  "Supraspinatus": "Shoulders", "Infraspinatus": "Shoulders", "Teres Minor": "Shoulders",
  "Subscapularis": "Shoulders", "Rotator Cuff": "Shoulders",

  // --- Legs ---
  "Quadriceps": "Legs", "Rectus Femoris": "Legs", "Vastus Lateralis": "Legs",
  "Vastus Medialis": "Legs", "Vastus Intermedius": "Legs", "Hamstrings": "Legs",
  "Biceps Femoris": "Legs", "Semitendinosus": "Legs", "Semimembranosus": "Legs",
  "Glutes": "Legs", "Gluteus Maximus": "Legs", "Gluteus Medius": "Legs", "Gluteus Minimus": "Legs",
  "Adductors": "Legs", "Sartorius": "Legs", "Tensor Fasciae Latae": "Legs", "Gracilis": "Legs",
  "Pectineus": "Legs", "Iliopsoas": "Legs", "Calves": "Legs", "Gastrocnemius": "Legs",
  "Soleus": "Legs", "Tibialis Anterior": "Legs", "Plantaris": "Legs", "Popliteus": "Legs",

  // --- Biceps ---
  "Biceps Brachii": "Biceps", "Biceps Brachii Long Head": "Biceps", "Biceps Brachii Short Head": "Biceps",
  "Brachialis": "Biceps", "Brachioradialis": "Biceps", "Coracobrachialis": "Biceps",

  // --- Triceps ---
  "Long Head": "Triceps", "Lateral Head": "Triceps", "Medial Head": "Triceps",

  // --- Forearms ---
  "Wrist Flexors": "Forearms", "Wrist Extensors": "Forearms", "Forearm Pronators": "Forearms",

  // --- Core ---
  "Abdominals": "Core", "Rectus Abdominis": "Core", "Obliques": "Core",
  "Transversus Abdominis": "Core",

  // --- Neck ---
  "Neck Flexors": "Neck", "Neck Extensors": "Neck",
};

function parseStrictFloat(val) {
  if (typeof val !== 'string') return NaN;
  const trimmed = val.trim();
  if (!trimmed) return NaN;
  const num = Number(trimmed);
  return Number.isFinite(num) ? num : NaN;
}

function toStrictBezierNumber(raw, defaultVal, key) {
  if (raw === undefined || raw === null) return defaultVal;
  if (typeof raw === 'boolean') {
    throw new TypeError(`Boolean is not valid for Bezier coordinate '${key}'`);
  }
  if (typeof raw === 'string') {
    if (!raw.trim()) {
      throw new RangeError(`Blank string is not valid for Bezier coordinate '${key}'`);
    }
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) {
      throw new RangeError(`Non-finite Bezier value in override`);
    }
    return parsed;
  }
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) {
      throw new RangeError(`Non-finite Bezier value in override`);
    }
    return raw;
  }
  throw new TypeError(`Invalid Bezier coordinate type for '${key}'`);
}

// Parse overrides from program markdown and clone/modify exercises list
export function getExercisesWithOverrides(logText, globalExercises) {
  if (!logText || !logText.toLowerCase().includes('override:')) return globalExercises;
  const lines = logText.split('\n').map(l => l.trim());
  const localExercises = globalExercises.map(ex => ({
    ...ex,
    muscles_distr: { ...ex.muscles_distr }
  }));
  
  for (const line of lines) {
    if (line.toLowerCase().startsWith('override:')) {
      const match = line.match(/^override:\s*([^|]+)\|\s*(.*)$/i);
      if (match) {
        const exName = match[1].trim();
        const propStr = match[2].trim();
        
        let exObj = localExercises.find(ex => ex.name.toLowerCase() === exName.toLowerCase());
        if (!exObj) {
          const baseSm = findBaseSmBenchExercise(localExercises);
          const smAngle = baseSm
            ? parseSmBenchAngle(exName, baseSm.default_angle ?? SM_BENCH_DEFAULT_ANGLE)
            : null;
          if (smAngle !== null) {
            exObj = buildSmBenchExercise(smAngle, baseSm, exName);
          } else {
            exObj = {
              name: exName,
              muscles_distr: {},
              fatigue: 5.0,
              load_coeff: 0.5,
              load_multiplier: 1.0,
              load_offset: 0.0,
              is_isolation: false
            };
          }
          localExercises.push(exObj);
        }
        
        const parts = propStr.split('|');
        for (const part of parts) {
          const eqIdx = part.indexOf('=');
          if (eqIdx !== -1) {
            const key = part.substring(0, eqIdx).trim().toLowerCase();
            const val = part.substring(eqIdx + 1).trim();
            
            if (key === 'fatigue') {
              const parsedVal = parseStrictFloat(val);
              if (Number.isFinite(parsedVal) && parsedVal >= 0.0) exObj.fatigue = parsedVal;
            } else if (key === 'load_coeff') {
              const parsedVal = parseStrictFloat(val);
              if (Number.isFinite(parsedVal) && parsedVal >= 0.0) exObj.load_coeff = parsedVal;
            } else if (key === 'load_multiplier') {
              const parsedVal = parseStrictFloat(val);
              if (Number.isFinite(parsedVal) && parsedVal > 0.0) exObj.load_multiplier = parsedVal;
            } else if (key === 'load_offset') {
              const parsedVal = parseStrictFloat(val);
              if (Number.isFinite(parsedVal)) exObj.load_offset = parsedVal;
            } else if (key === 'is_isolation') {
              exObj.is_isolation = val.toLowerCase() === 'true' || val === '1';
            } else if (key === 'is_unilateral') {
              exObj.is_unilateral = val.toLowerCase() === 'true' || val === '1';
            } else if (key === 'muscles_distr') {
              try {
                const parsedDistr = JSON.parse(val);
                if (!parsedDistr || typeof parsedDistr !== 'object' || Array.isArray(parsedDistr)) {
                  throw new TypeError('muscles_distr in override must be a plain object');
                }
                let totalMag = 0.0;
                const normalizedDistr = {};
                for (const [mKey, prof] of Object.entries(parsedDistr)) {
                  if (prof && typeof prof === 'object' && !Array.isArray(prof)) {
                    const x0 = toStrictBezierNumber(prof.x0, 0.0, 'x0');
                    const y0 = toStrictBezierNumber(prof.y0, 1.0, 'y0');
                    const x1 = toStrictBezierNumber(prof.x1, 0.33, 'x1');
                    const y1 = toStrictBezierNumber(prof.y1, 1.0, 'y1');
                    const x2 = toStrictBezierNumber(prof.x2, 0.66, 'x2');
                    const y2 = toStrictBezierNumber(prof.y2, 1.0, 'y2');
                    const x3 = toStrictBezierNumber(prof.x3, 1.0, 'x3');
                    const y3 = toStrictBezierNumber(prof.y3, 1.0, 'y3');
                    const mag = toStrictBezierNumber(prof.magnitude, 0.0, 'magnitude');
                    if (!(0.0 <= x0 && x0 < x1 && x1 < x2 && x2 < x3 && x3 <= 1.0)) {
                      throw new RangeError(`Non-monotone or out-of-domain Bezier x profile: ${x0}, ${x1}, ${x2}, ${x3}`);
                    }
                    if (Math.min(y0, y1, y2, y3) < 0.0 || mag < 0.0) {
                      throw new RangeError(`Negative Bezier y or magnitude in override`);
                    }
                    normalizedDistr[mKey] = { ...prof, x0, y0, x1, y1, x2, y2, x3, y3, magnitude: mag };
                    totalMag += mag;
                  } else if (typeof prof === 'number') {
                    if (!Number.isFinite(prof) || prof < 0.0) {
                      throw new RangeError(`Invalid muscle magnitude: ${prof}`);
                    }
                    normalizedDistr[mKey] = prof;
                    totalMag += prof;
                  } else {
                    throw new TypeError(`Invalid muscle distribution entry for ${mKey}`);
                  }
                }
                if (Object.keys(normalizedDistr).length > 0 && totalMag <= 0.0) {
                  throw new RangeError('Muscle distribution magnitudes must sum to a positive value');
                }
                if (totalMag > 0 && Math.abs(totalMag - 1.0) > 1e-12) {
                  for (const [mKey, prof] of Object.entries(normalizedDistr)) {
                    if (prof && typeof prof === 'object') {
                      prof.magnitude /= totalMag;
                    } else if (typeof prof === 'number') {
                      normalizedDistr[mKey] = prof / totalMag;
                    }
                  }
                }
                exObj.muscles_distr = normalizedDistr;
              } catch (e) {
                console.error('Failed to parse muscles_distr JSON in override:', val, e);
              }
            }
          }
        }
      }
    }
  }
  return localExercises;
}

// Replicate Python's get_close_matches using Levenshtein distance
function levenshteinDistance(s1, s2) {
  const m = s1.length;
  const n = s2.length;
  if (m === 0) return n;
  if (n === 0) return m;
  let prev = new Array(n + 1);
  let curr = new Array(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;
  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    for (let j = 1; j <= n; j++) {
      if (s1[i - 1] === s2[j - 1]) {
        curr[j] = prev[j - 1];
      } else {
        curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + 1);
      }
    }
    const temp = prev;
    prev = curr;
    curr = temp;
  }
  return prev[n];
}

function getStringSimilarity(s1, s2) {
  const dist = levenshteinDistance(s1, s2);
  const maxLen = Math.max(s1.length, s2.length);
  if (maxLen === 0) return 1.0;
  return 1.0 - dist / maxLen;
}

// Hard map from Analyzer.py (enhanced to fix matching bug)
const HARD_MAP = {
  // --- CHEST ---
  "flat db bench": "Flat DB Bench",
  "spinte db": "Flat DB Bench", "spinte manubri": "Flat DB Bench", "panca piana db": "Flat DB Bench",
  "spinte 20": "20 DB Bench", "spinte db 20": "20 DB Bench", "spinte manubri 20": "20 DB Bench",
  "spinte 32": "32 DB Bench", "spinte db 32": "32 DB Bench", "spinte manubri 32": "32 DB Bench",
  "spinte 45": "45 DB Bench", "spinte db 45": "45 DB Bench", "spinte manubri 45": "45 DB Bench",
  "panca piana": "Flat Barbell Bench", "panca piana bil": "Flat Barbell Bench",
  "panca 20": "20 Barbell Bench", "panca 32": "32 Barbell Bench", "panca 45": "45 Barbell Bench",
  "croci db": "DB Flies", "croci manubri": "DB Flies",
  "croci cavo basso": "Low Cable Flies", "croci basse": "Low Cable Flies",
  "croci cavo alto": "High Cable Flies", "croci alte": "High Cable Flies",
  "croci alt 15": "High Cable Flies", "croci alt": "High Cable Flies",
  "croci incl": "Incl Cable Flies", "croci cavo incl": "Incl Cable Flies",
  "croci panca incl": "Incl Cable Flies", "croci cavi": "Low Cable Flies",
  "pec dec": "Pec Deck", "butterfly": "Pec Deck", "pectoral": "Pec Deck",
  "flex chest press": "Flex Chest Press", "convergent chest press": "Flex Chest Press",
  "chest press convergente": "Flex Chest Press", "diamond chest press": "Flex Chest Press",
  "chest press": "Chest Press",

  // --- BACK ---
  "lat machine": "Lat Machine", "lat presa larga": "Lat Machine", "lat": "Lat Machine",
  "lat machine alternative": "Lat Machine Alternative",
  "pulley stretta": "Close Pulley", "pulley presa stretta": "Close Pulley",
  "pulley larga": "Wide Pulley", "pulley presa larga": "Wide Pulley",
  "pulley sa": "SA Pulley", "pulley mono": "SA Pulley", "pulley single arm": "SA Pulley",
  "t-bar": "T-Bar", "tbar": "T-Bar", "t bar": "T-Bar",
  "machine t-bar": "Machine T-Bar", "t-bar macch": "Machine T-Bar",
  "pullover": "Pullover", "pullover cavo": "Pullover",
  "sa pulldown": "SA Cable Pulldown", "single arm pulldown": "SA Cable Pulldown", "pulldown cavo": "SA Cable Pulldown",
  "sa machine pulldown": "SA Machine Pulldown", "pulldown macch": "SA Machine Pulldown",
  "pulldown single arm macch": "SA Machine Pulldown",
  "chin up": "Chin-Ups", "max chin up": "Chin-Ups", "trazioni": "Chin-Ups",

  // --- SHOULDERS ---
  "lr": "LR", "lr 49": "LR 49", "alzate laterali 49": "LR 49", "alzate laterali": "LR", "lateral raise": "LR",
  "lrc": "LRC", "alzate laterali cavo": "LRC", "lateral raise cable": "LRC",
  "shoulder press": "Machine Shoulder Press", "press macch": "Machine Shoulder Press",
  "spinte macch": "Machine Shoulder Press",
  "extra": "Shoulder Extra-Rotations", "extra rotazioni": "Shoulder Extra-Rotations",
  "sa high cable rear delt": "SA High Cable Rear Delt", "high cable rear delt sa": "SA High Cable Rear Delt",
  "cable rear delt sa": "SA High Cable Rear Delt", "rear delt cavo alto": "SA High Cable Rear Delt",
  "rear delt cavo": "SA High Cable Rear Delt", "sa cable rear delt": "SA High Cable Rear Delt",
  "rear delt fly cavo": "SA High Cable Rear Delt",

  // --- LEGS ---
  "squat": "Barbell Squat", "back squat": "Barbell Squat",
  "pressa": "Leg Press 45", "leg press": "Leg Press 45", "pressa 45": "Leg Press 45",
  "hack squat": "Hack Squat", "hack": "Hack Squat",
  "sissy": "Sissy Squat", "sissy squat": "Sissy Squat",
  "rdl": "RDL", "stacchi rumeni": "RDL", "rumeni": "RDL",
  "stacco gambe tese": "Stiff Leg Deadlift", "sldl": "Stiff Leg Deadlift",
  "deadlift": "Deadlift", "stacco": "Deadlift", "stacco terra": "Deadlift",
  "leg curl": "Leg Curl", "leg curl sdraiato": "Leg Curl",
  "leg ext": "Leg Extension", "leg extension": "Leg Extension",
  "standing calf": "Standing Calf Raises", "standing calf raise": "Standing Calf Raises",
  "standing calf raises": "Standing Calf Raises", "calf": "Standing Calf Raises", "polpacci": "Standing Calf Raises",
  "seated calf": "Seated Calf Raises", "seated calf raise": "Seated Calf Raises", "seated calf raises": "Seated Calf Raises",

  // --- ARMS (Biceps) ---
  "curl 45": "45 Incl Curl", "curl incl 45": "45 Incl Curl", "curl inclinata 45": "45 Incl Curl",
  "curl 49": "49 Incl Curl", "curl incl 49": "49 Incl Curl", "curl panca inclinata 49": "49 Incl Curl",
  "hammer db": "DB Hammer", "hammer manubri": "DB Hammer", "bicipiti hammer": "DB Hammer",
  "preacher": "Preacher Curl", "scott": "Preacher Curl", "panca scott": "Preacher Curl",
  "sa bayesian curl": "SA Bayesian Curl", "bayesian curl sa": "SA Bayesian Curl",
  "bayesian curl": "SA Bayesian Curl", "bayesian": "SA Bayesian Curl",
  "biceps curl db reverse scott bench": "Reverse Scott DB Curl",
  "reverse scott db curl": "Reverse Scott DB Curl",
  "spider curl db": "Reverse Scott DB Curl",
  "spider curl manubri": "Reverse Scott DB Curl",

  // --- ARMS (Triceps) ---
  "fr pr c": "Cable French Press", "french press cavo": "Cable French Press",
  "pushdown 54": "Bench 54 Pushdown", "push down panca 54": "Bench 54 Pushdown", "pd cavo panca 54": "Bench 54 Pushdown", "push down 54": "Bench 54 Pushdown",
  "pushdown incl": "Bench 54 Pushdown", "incl cable pushdown": "Bench 54 Pushdown", "push down inclinata": "Bench 54 Pushdown", "pushdown inclinata": "Bench 54 Pushdown", "pushdown cavo incl": "Bench 54 Pushdown",
  "low cable triceps": "Low Cable Triceps", "tricipiti cavo basso": "Low Cable Triceps",
  "bench 54 triceps": "Bench 54 Triceps", "tricipiti panca 54": "Bench 54 Triceps",

  // --- FOREARMS ---
  "cable cupping": "Cable Cupping", "cupping al cavo": "Cable Cupping", "cupping cavo": "Cable Cupping", "cupping": "Cable Cupping",
  "cable pronation": "Cable Pronation", "pronation al cavo": "Cable Pronation", "pronation cavo": "Cable Pronation", "pronazione al cavo": "Cable Pronation", "pronazione cavo": "Cable Pronation", "pronation": "Cable Pronation",
  "rising": "Rising", "rising curl": "Rising", "cable rising": "Rising", "rising al cavo": "Rising", "rising cavo": "Rising",
  "cable back pressure": "Cable Back Pressure", "back pressure": "Cable Back Pressure", "pulley back pressure": "Cable Back Pressure", "back pressure al cavo": "Cable Back Pressure", "back pressure cavo": "Cable Back Pressure", "back pressure al pulley": "Cable Back Pressure", "back pressure pulley": "Cable Back Pressure",

  // --- CORE ---
  "dragon flag": "Dragon Flag Raises", "dragon flag raises": "Dragon Flag Raises",
  "hanging leg": "Hanging Leg Raises", "hanging leg raises": "Hanging Leg Raises", "leg raises": "Hanging Leg Raises",
  "knee raises": "Hanging Leg Raises",
  "crunch": "Crunch"
};

const SORTED_HARD_MAP_KEYS = Object.keys(HARD_MAP).sort((a, b) => b.length - a.length);
const HARD_MAP_PATTERNS = SORTED_HARD_MAP_KEYS.map((key) => {
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return {
    key,
    regex: new RegExp(`(?:^|[^a-z0-9])${escaped}(?:$|[^a-z0-9])`, 'i')
  };
});

export function matchExercise(rawName, exercises) {
  const namePart = rawName.split('|')[0];
  const rawLower = namePart.trim().toLowerCase();
  const { byLowerName, byExactName } = getExerciseLookupMaps(exercises);

  const exactLowerMatch = byLowerName.get(rawLower);
  if (exactLowerMatch) {
    return exactLowerMatch;
  }

  const rawClean = namePart
    .replace(CLEAN_NAME_REGEX, '')
    .replace(/\|/g, '')
    .replace(/\s+/g, ' ')
    .toLowerCase()
    .trim();

  // Try exact match after cleaning noise tags (before HARD_MAP so e.g. "Stiff Leg Deadlift 2s" or "Flat Barbell Bench 2s" resolves accurately)
  const cleanMatch = byLowerName.get(rawClean);
  if (cleanMatch) {
    return cleanMatch;
  }

  // Dynamic parametric resolution for Smith Machine Bench across any integer angle [-30, 90]
  const baseSm = findBaseSmBenchExercise(exercises);
  if (baseSm) {
    const smAngle = parseSmBenchAngle(rawName, baseSm.default_angle ?? SM_BENCH_DEFAULT_ANGLE);
    if (smAngle !== null) {
      return buildSmBenchExercise(smAngle, baseSm);
    }
  }

  // Word-boundary HARD_MAP match on rawLower, then rawClean
  for (const { key, regex } of HARD_MAP_PATTERNS) {
    if (regex.test(rawLower)) {
      const target = byExactName.get(HARD_MAP[key]);
      if (target) return target;
    }
  }

  for (const { key, regex } of HARD_MAP_PATTERNS) {
    if (regex.test(rawClean)) {
      const target = byExactName.get(HARD_MAP[key]);
      if (target) return target;
    }
  }

  // Fallback to fuzzy matching
  let bestMatch = null;
  let bestScore = -1;
  const cutoff = 0.4;

  for (const ex of exercises) {
    const score = getStringSimilarity(rawClean, ex.name.toLowerCase());
    if (score > bestScore && score >= cutoff) {
      bestScore = score;
      bestMatch = ex;
    }
  }

  return bestMatch;
}

export function parseRestTime(line) {
  const parts = line.split('|');
  if (parts.length < 2) return 120;
  const restPattern = /^(?:(\d+)'\s*)?(?:(\d+)")?$/;
  const trySegment = (seg) => {
    const trimmed = seg.trim();
    if (!trimmed) return null;
    const match = trimmed.match(restPattern);
    if (match && (match[1] || match[2])) {
      const m = match[1] ? parseInt(match[1], 10) : 0;
      const s = match[2] ? parseInt(match[2], 10) : 0;
      return m * 60 + s;
    }
    return null;
  };

  const firstCol = parts[1].trim();
  if (firstCol) {
    const parsed = trySegment(firstCol);
    return parsed !== null ? parsed : 120;
  }

  for (let i = 2; i < parts.length; i++) {
    const parsed = trySegment(parts[i]);
    if (parsed !== null) return parsed;
  }
  return 120;
}

function parseRepToken(repStr, loads, dropsetId = null) {
  const setsOut = [];
  const repParts = repStr.split('/');
  for (let i = 0; i < repParts.length; i++) {
    const rp = repParts[i]
      .trim()
      .replace(/\s*([+@])\s*/g, '$1')
      .replace(/\s*\(\s*(\d+)\s*\)/g, '($1)')
      .replace(/\s+([LR])$/i, '$1');
    if (!rp) continue;
    const load = i < loads.length ? loads[i] : loads[loads.length - 1];
    
    // Regex matching e.g. 10(2)+3@8.5, 9+3L, 8@8R
    // Group 1: base reps
    // Group 2: assisted reps
    // Group 3: partial reps
    // Group 4: RPE
    // Group 5: optional single-limb side ('L' | 'R')
    const match = rp.match(/^(\d+)(?:\((\d+)\))?(?:\+(\d+))?(?:@(\d+(?:\.\d+)?))?([LR])?$/i);
    if (match) {
      let base = parseInt(match[1], 10);
      const rawAssisted = match[2] ? parseInt(match[2], 10) : 0;
      const assisted = Math.min(rawAssisted, base);
      const partial = match[3] ? parseInt(match[3], 10) : 0;
      const rpe = match[4] ? Math.min(10.0, Math.max(0.0, parseFloat(match[4]))) : 9.0;
      const side = match[5] ? match[5].toUpperCase() : null;
      
      if (assisted > 0) {
        base = base - assisted;
      }
      
      // Calculate effective reps taking RPE, partials, and assisted reps into account
      const effBase = Math.min(base, Math.max(0, rpe - 4.0));
      const effectiveReps = effBase + (assisted * COEFF_ASSISTED) + (partial * COEFF_PARTIAL);
      const totalReps = base + (assisted * COEFF_ASSISTED) + (partial * COEFF_PARTIAL);
      
      setsOut.push({
        load,
        base_reps: base,
        assisted_reps: assisted,
        partial_reps: partial,
        rpe,
        effectiveReps,
        totalReps,
        ...(side ? { side } : {}),
        ...(dropsetId ? { dropsetId } : {})
      });
    }
  }
  return setsOut;
}

export function parseUnilateralFromLine(line) {
  if (typeof line !== 'string') return false;
  const code = line.split('--')[0];
  const parts = code.split('|');
  if (parts.length < 2) return false;
  for (let i = 1; i < parts.length; i++) {
    if (/^U$/i.test(parts[i].trim())) return true;
  }
  return false;
}

function parseTempoFromComment(comment) {
  const commentClean = (comment || "").trim();
  const match = commentClean.match(/\b(\d+(?:\.\d+)?)\s*-\s*(\d+(?:\.\d+)?)\s*-\s*(\d+(?:\.\d+)?)\s*-\s*(\d+(?:\.\d+)?)\b/);
  if (match) {
    return [
      parseFloat(match[1]),
      parseFloat(match[2]),
      parseFloat(match[3]),
      parseFloat(match[4])
    ];
  }
  return [1.0, 0.0, 2.0, 0.0];
}

export function parseTempoFromLine(line) {
  const parts = line.split('|');
  const comment = parts.length > 2 ? parts.slice(2).join(' | ') : "";
  return parseTempoFromComment(comment);
}

/**
 * Calculates the Time Under Tension (TUT) for each rep in a set.
 * 
 * The TUT for a standard rep is the sum of concentric, pauses, and eccentric phases.
 * As the set approaches failure (measured by RIR = Reps In Reserve), reps become
 * progressively slower. We apply a 'slowdown' modifier to the concentric phase based on the RIR:
 * - RIR < 1.0 (grind): +1.60 seconds
 * - 1.0 <= RIR < 2.0: +1.00 seconds
 * - 2.0 <= RIR < 3.0: +0.60 seconds
 * - 3.0 <= RIR < 4.0: +0.35 seconds
 * - 4.0 <= RIR < 5.0: +0.15 seconds
 * - RIR >= 5.0: +0.00 seconds
 * 
 * Partial reps are assumed to take half the normal TUT.
 */
export function calculateSetTuts(baseReps, assistedReps, partialReps, rpe, concentric, shorteningPause, eccentric, lengtheningPause) {
  const tuts = [];
  const clampedRpe = Math.min(10.0, Math.max(0.0, rpe));
  
  // 1. Base reps
  for (let j = 0; j < baseReps; j++) {
    const rir = (10.0 - clampedRpe) + (baseReps - 1 - j);
    let slowdown;
    if (rir >= 5.0) {
      slowdown = 0.0;
    } else if (rir >= 4.0) {
      slowdown = 0.15;
    } else if (rir >= 3.0) {
      slowdown = 0.35;
    } else if (rir >= 2.0) {
      slowdown = 0.60;
    } else if (rir >= 1.0) {
      slowdown = 1.00;
    } else {
      slowdown = 1.60;
    }
    
    const repTut = (concentric + slowdown) + shorteningPause + eccentric + lengtheningPause;
    tuts.push(repTut);
  }
  
  // 2. Assisted reps
  for (let j = 0; j < assistedReps; j++) {
    const repTut = concentric + shorteningPause + eccentric + lengtheningPause;
    tuts.push(repTut);
  }
  
  // 3. Partial reps
  for (let j = 0; j < partialReps; j++) {
    const repTut = 0.5 * (concentric + shorteningPause + eccentric + lengtheningPause);
    tuts.push(repTut);
  }
  
  return tuts;
}

export function computeEffectiveTut(tuts, baseReps, rpe) {
  if (!tuts || tuts.length === 0) return 0.0;
  const clampedRpe = Math.min(10.0, Math.max(0.0, rpe));
  const effBase = Math.min(baseReps, Math.max(0.0, clampedRpe - 4.0));
  const fullEff = Math.floor(effBase);
  const fracEff = effBase - fullEff;
  const startIndex = Math.max(0, baseReps - fullEff);
  const boundedEnd = Math.min(baseReps, tuts.length);
  const boundedStart = Math.min(startIndex, boundedEnd);
  let baseTut = tuts.slice(boundedStart, boundedEnd).reduce((sum, val) => sum + val, 0);
  if (fracEff > 0 && startIndex > 0 && startIndex - 1 < tuts.length) {
    baseTut += fracEff * tuts[startIndex - 1];
  }
  const extendedTut = tuts.slice(boundedEnd).reduce((sum, val) => sum + val, 0);
  return baseTut + extendedTut;
}

/**
 * Returns the magnitude-weighted stretched-ROM area fraction across [0, xCut]
 * for an exercise's muscle distribution using exact 3-point Gauss-Legendre quadrature.
 */
export function computeExerciseStretchFraction(exObj, xCut = 0.3333) {
  if (!exObj || !exObj.muscles_distr) return 0.3333;
  const isDefaultCut = xCut === 0.3333;
  if (isDefaultCut) {
    const cached = stretchFractionCache.get(exObj);
    if (cached !== undefined) return cached;
  }
  let weighted = 0.0;
  let totalMag = 0.0;
  for (const prof of Object.values(exObj.muscles_distr)) {
    if (prof && typeof prof === 'object') {
      const mag = typeof prof.magnitude === 'number' ? prof.magnitude : 0.0;
      const x0 = prof.x0 ?? 0.0;
      const y0 = prof.y0 ?? 1.0;
      const x1 = prof.x1 ?? 0.33;
      const y1 = prof.y1 ?? 1.0;
      const x2 = prof.x2 ?? 0.66;
      const y2 = prof.y2 ?? 1.0;
      const x3 = prof.x3 ?? 1.0;
      const y3 = prof.y3 ?? 1.0;
      const area = bezierArea(x0, y0, x1, y1, x2, y2, x3, y3);
      if (area > 0.0) {
        const frac = bezierPartialFraction(x0, y0, x1, y1, x2, y2, x3, y3, xCut);
        weighted += mag * frac;
        totalMag += mag;
      }
    } else if (typeof prof === 'number' && prof > 0.0) {
      weighted += prof * 0.3333;
      totalMag += prof;
    }
  }
  const result = totalMag > 0.0 ? weighted / totalMag : 0.3333;
  if (isDefaultCut) {
    stretchFractionCache.set(exObj, result);
  }
  return result;
}

/**
 * Two-compartment neuromuscular fatigue model returning `{ systemic, local }`.
 *
 * - Systemic (CNS / axial) fatigue uses a convex RIR effort kernel `exp(-k * RIR)`,
 *   sub-linear TUT scaling `(tau / tau_ref)^gamma`, convex exercise scaling `(F_ex / 5)^p`,
 *   and decoupled beyond-failure weights, modulated by rest density and set accumulation.
 * - Local (peripheral / tissue) fatigue adds a per-rep metabolic floor, higher lengthened-partial
 *   weighting, stretched-ROM mechanical strain from the exercise's Bezier profile, and
 *   single-joint local concentration.
 */
export function calculateSetFatigueComponents(
  baseReps,
  assistedReps,
  partialReps,
  rpe,
  concentric,
  shorteningPause,
  eccentric,
  lengtheningPause,
  fatigue,
  loadCoeff = 1.0,
  tuts = null,
  setIndex = 0,
  restSeconds = 120.0,
  isDropset = false,
  stretchFraction = 0.3333,
  isIsolation = false
) {
  void loadCoeff;
  const clampedRpe = Math.min(10.0, Math.max(0.0, rpe));
  const actualTuts = (tuts && tuts.length > 0)
    ? tuts
    : calculateSetTuts(baseReps, assistedReps, partialReps, clampedRpe, concentric, shorteningPause, eccentric, lengtheningPause);

  let effSys = 0.0;
  let effLoc = 0.0;

  // 1. Base reps
  const nBase = Math.min(baseReps, actualTuts.length);
  for (let j = 0; j < nBase; j++) {
    const rir = (10.0 - clampedRpe) + (baseReps - 1 - j);
    const gRir = Math.exp(-FATIGUE_RIR_DECAY * rir);
    const tauScale = Math.pow(Math.max(0.0, actualTuts[j]) / FATIGUE_TUT_REF, FATIGUE_TUT_EXP);
    effSys += gRir * tauScale;
    effLoc += (gRir + FATIGUE_MET_FLOOR) * tauScale;
  }

  // 2. Assisted (forced) reps past failure
  for (let j = 0; j < assistedReps; j++) {
    const idx = baseReps + j;
    if (idx >= actualTuts.length) break;
    const tauScale = Math.pow(Math.max(0.0, actualTuts[idx]) / FATIGUE_TUT_REF, FATIGUE_TUT_EXP);
    effSys += FATIGUE_BETA_ASS_SYS * tauScale;
    effLoc += FATIGUE_BETA_ASS_LOC * tauScale;
  }

  // 3. Partial reps past failure
  for (let j = 0; j < partialReps; j++) {
    const idx = baseReps + assistedReps + j;
    if (idx >= actualTuts.length) break;
    const tauScale = Math.pow(Math.max(0.0, actualTuts[idx]) / FATIGUE_TUT_REF, FATIGUE_TUT_EXP);
    effSys += FATIGUE_BETA_PART_SYS * tauScale;
    effLoc += FATIGUE_BETA_PART_LOC * tauScale;
  }

  const idx = Math.max(0, Math.trunc(setIndex || 0));
  const rEff = isDropset ? 0.0 : Math.max(0.0, Number.isFinite(restSeconds) ? restSeconds : 120.0);
  const rhoRest = (idx > 0 || isDropset)
    ? (1.0 + FATIGUE_REST_AMP * Math.exp(-rEff / FATIGUE_REST_TAU))
    : 1.0;
  const setAcc = 1.0 + FATIGUE_SET_ACC * idx;

  const sSys = Math.pow(Math.max(0.0, fatigue) / 5.0, FATIGUE_SYS_EXP);
  const sf = Math.min(1.0, Math.max(0.0, stretchFraction));
  const sLoc = (1.0 + FATIGUE_STRETCH_WEIGHT * sf) * (isIsolation ? (1.0 + FATIGUE_ISO_BONUS) : 1.0);

  return {
    systemic: FATIGUE_SYS_SCALE * sSys * effSys * rhoRest * setAcc,
    local: FATIGUE_LOC_SCALE * sLoc * effLoc * rhoRest * setAcc,
  };
}

/**
 * Returns systemic (CNS / axial) fatigue for a set.
 */
export function calculateSetFatigue(
  baseReps,
  assistedReps,
  partialReps,
  rpe,
  concentric,
  shorteningPause,
  eccentric,
  lengtheningPause,
  fatigue,
  loadCoeff = 1.0,
  tuts = null,
  setIndex = 0,
  restSeconds = 120.0,
  isDropset = false,
  stretchFraction = 0.3333,
  isIsolation = false
) {
  return calculateSetFatigueComponents(
    baseReps,
    assistedReps,
    partialReps,
    rpe,
    concentric,
    shorteningPause,
    eccentric,
    lengtheningPause,
    fatigue,
    loadCoeff,
    tuts,
    setIndex,
    restSeconds,
    isDropset,
    stretchFraction,
    isIsolation
  ).systemic;
}


function parseLoadSpec(loadStr) {
  const trimmed = loadStr.trim();
  if (!trimmed) return null;
  const parts = trimmed.includes('/') ? trimmed.split('/') : [trimmed];
  const parsed = parts.map(p => parseStrictFloat(p));
  if (parsed.length === 0 || !parsed.every(Number.isFinite)) return null;
  return parsed;
}

export function parseLine(line, lineIndex = 0) {
  let cleanLine = line.split('--')[0].replace(/(?:\b|(?<=^))old\s+/gi, '').trim();
  if (!cleanLine) return [];

  let dropsetCounter = 0;
  const nextDropsetId = () => `ds_${lineIndex}_${dropsetCounter++}`;

  const tokens = cleanLine.split(',').map(t => t.trim()).filter(Boolean);
  let currentLoads = [0.0];
  let seqLoads = null;
  let seqLoadIdx = 0;
  const parsedSets = [];

  for (const token of tokens) {
    if (token.includes('..')) {
      const subparts = token.split('..');
      const repStr = subparts[subparts.length - 1].trim();
      const hasSlash = repStr.includes('/');
      const dsId = hasSlash ? nextDropsetId() : null;

      if (subparts.length > 2) {
        const loadStr = subparts.slice(0, -1).join('/').trim();
        const parsedLoads = parseLoadSpec(loadStr);
        if (parsedLoads) {
          if (hasSlash) {
            currentLoads = parsedLoads;
            seqLoads = null;
          } else {
            seqLoads = parsedLoads;
            seqLoadIdx = 0;
            currentLoads = [seqLoads[0]];
          }
        }
      } else {
        seqLoads = null;
        const loadStr = subparts[0].trim();
        const parsedLoads = parseLoadSpec(loadStr);
        if (parsedLoads) {
          currentLoads = parsedLoads;
        }
      }

      if (repStr) {
        const loadsForToken = (seqLoads && !hasSlash)
          ? [seqLoads[Math.min(seqLoadIdx++, seqLoads.length - 1)]]
          : currentLoads;
        parsedSets.push(...parseRepToken(repStr, loadsForToken, dsId));
      }
    } else {
      const hasSlash = token.includes('/');
      const dsId = hasSlash ? nextDropsetId() : null;
      const loadsForToken = (seqLoads && !hasSlash)
        ? [seqLoads[Math.min(seqLoadIdx++, seqLoads.length - 1)]]
        : currentLoads;
      parsedSets.push(...parseRepToken(token, loadsForToken, dsId));
    }
  }
  return parsedSets;
}

/**
 * Parses a raw markdown workout log into a structured array of WorkoutExercise objects.
 * It handles:
 * - Exercise overrides (`override: ...`)
 * - Session numbers (`# 1`)
 * - Exercise headers (`Lat Machine | 2' | 1-0-2-0`)
 * - Sets and loads (`90.. 10+2, 8@8.5`)
 * And calculates TUT and effective reps for each parsed set.
 */
export function parseLogbook(logText, exercises) {
  const lines = logText.split('\n');
  const localExercises = getExercisesWithOverrides(logText, exercises);
  const workoutData = [];
  const sessionDates = new Map();
  let currentExercise = null;
  let currentWeek = 1;
  let currentSession = 0;
  let inDatesBlock = false;
  let startIdx = 0;

  const advanceSessionSkippedWeeks = (exerciseItem, sessionNum, weekNum) => {
    const slots = sessionDates.get(sessionNum);
    if (!slots || slots.length === 0) return weekNum;
    let wk = weekNum;
    while (wk - 1 < slots.length && slots[wk - 1].skipped) {
      const slot = slots[wk - 1];
      exerciseItem.weeks.push({
        week_num: wk,
        date: null,
        sets: [],
        skipped: true,
        raw_line: slot.rawLine,
        lineIndex: slot.lineIndex,
      });
      wk++;
    }
    return wk;
  };

  // Skip leading closed YAML frontmatter block (`--- ... ---` / `...`)
  let firstNonEmpty = -1;
  for (let k = 0; k < lines.length; k++) {
    if (lines[k].trim().length > 0) {
      firstNonEmpty = k;
      break;
    }
  }
  if (firstNonEmpty !== -1 && lines[firstNonEmpty].trim() === '---') {
    for (let k = firstNonEmpty + 1; k < lines.length; k++) {
      const t = lines[k].trim();
      if (t.startsWith('#')) break;
      if (t === '---' || t === '...') {
        startIdx = k + 1;
        break;
      }
    }
  }

  for (let i = startIdx; i < lines.length; i++) {
    const line = lines[i].trim();
    if (line.length === 0) {
      continue;
    }
    try {
      if (line.startsWith('#')) {
        if (/^#(?!#)/.test(line)) {
          const match = line.match(/\d+/);
          currentSession = match ? parseInt(match[0], 10) : (currentSession + 1);
        }
        inDatesBlock = false;
        currentExercise = null;
        continue;
      }

      if (line.toLowerCase().startsWith('override:')) {
        inDatesBlock = false;
        continue;
      }

      if (isDatesHeader(line)) {
        inDatesBlock = true;
        currentExercise = null;
        if (!sessionDates.has(currentSession)) {
          sessionDates.set(currentSession, []);
        }
        continue;
      }

      if (inDatesBlock) {
        if (isSkipLine(line)) {
          sessionDates.get(currentSession).push({ date: null, skipped: true, rawLine: line, lineIndex: i });
          continue;
        }
        if (isDateLine(line)) {
          sessionDates.get(currentSession).push({ date: parseDateTokenToISO(line), skipped: false, rawLine: line, lineIndex: i });
          continue;
        }
        inDatesBlock = false;
      }

      if (
        line.startsWith('>') ||
        /^(?:[-*_]\s*){3,}$/.test(line) ||
        /^[-*+]\s+/.test(line)
      ) {
        continue;
      }

      if (isSkipLine(line)) {
        if (currentExercise) {
          currentExercise.weeks.push({
            week_num: currentWeek,
            date: null,
            sets: [],
            skipped: true,
            raw_line: line,
            lineIndex: i,
          });
          currentWeek++;
        }
        continue;
      }

      // Check if it's a rep/set log line (contains load.. or rep/set syntax with optional 'old ' prefixes)
      const lineNoComment = line.split('--')[0];
      const lineNoCommentTrim = lineNoComment.trim();
      const lineNoOld = lineNoComment.replace(/(?:\b|(?<=^))old\s+/gi, '').trim();
      const isLogLine = !lineNoComment.includes('|') && !isDateLine(lineNoCommentTrim) && (
        /(?:^|\s)-?[\d.]+(?:\/-?[\d.]+)*\s*\.\./.test(lineNoOld) ||
        (lineNoOld.length > 0 && /\d/.test(lineNoOld) && /^[\d().+/@,\sLR]+$/i.test(lineNoOld))
      );

      if (isLogLine) {
        if (currentExercise) {
          let parsedSets = parseLine(line, i);

          let prevNonEmptyWeek = null;
          for (let wIdx = currentExercise.weeks.length - 1; wIdx >= 0; wIdx--) {
            const candidate = currentExercise.weeks[wIdx];
            if (!candidate.skipped && candidate.sets.length > 0) {
              prevNonEmptyWeek = candidate;
              break;
            }
          }

          // Carry forward load if empty (e.g. "85.." or "85.., 75.." when reps exist from prev non-skipped week)
          if (parsedSets.length === 0 && lineNoComment.includes('..') && prevNonEmptyWeek) {
            const cleanCf = lineNoComment.replace(/(?:\b|(?<=^))old\s+/gi, '').trim();
            const rawTokens = cleanCf.split(',').map(t => t.trim()).filter(Boolean);
            const collectedLoads = [];
            let validCf = rawTokens.length > 0;
            for (const tok of rawTokens) {
              if (!tok.includes('..')) {
                validCf = false;
                break;
              }
              const sub = tok.split('..');
              if (sub[sub.length - 1].trim().length > 0) {
                validCf = false;
                break;
              }
              const loadStr = sub.length > 2 ? sub.slice(0, -1).join('/').trim() : sub[0].trim();
              const parsed = parseLoadSpec(loadStr);
              if (!parsed) {
                validCf = false;
                break;
              }
              collectedLoads.push(...parsed);
            }
            const loads = validCf && collectedLoads.length > 0 ? collectedLoads : null;
            if (loads) {
              const prevSets = prevNonEmptyWeek.sets;
              const dsDropCounters = new Map();
              let nonDsIdx = 0;
              parsedSets = prevSets.map((s) => {
                let loadIdx;
                if (s.dropsetId) {
                  loadIdx = dsDropCounters.get(s.dropsetId) || 0;
                  dsDropCounters.set(s.dropsetId, loadIdx + 1);
                } else {
                  loadIdx = nonDsIdx++;
                }
                const load = loadIdx < loads.length ? loads[loadIdx] : loads[loads.length - 1];
                const effBase = Math.min(s.base_reps, Math.max(0, s.rpe - 4.0));
                const effectiveReps = effBase + (s.assisted_reps * COEFF_ASSISTED) + (s.partial_reps * COEFF_PARTIAL);
                const totalReps = s.base_reps + (s.assisted_reps * COEFF_ASSISTED) + (s.partial_reps * COEFF_PARTIAL);
                return {
                  ...s,
                  load,
                  effectiveReps,
                  totalReps,
                  fatigue: s.fatigue,
                  localFatigue: s.localFatigue
                };
              });
            }
          }

          if (parsedSets.length === 0) {
            continue;
          }

          currentWeek = advanceSessionSkippedWeeks(currentExercise, currentSession, currentWeek);

          const exObj = currentExercise.exercise_obj;
          const exStretch = computeExerciseStretchFraction(exObj);
          const exFat = exObj ? exObj.fatigue : 5.0;
          const exLc = exObj ? exObj.load_coeff : 0.5;
          const exIso = Boolean(exObj && exObj.is_isolation);
          let prevDsId = null;

          parsedSets = parsedSets.map((s, setIdx) => {
            const isDsCont = Boolean(s.dropsetId && s.dropsetId === prevDsId);
            const tuts = s.tuts || calculateSetTuts(
              s.base_reps,
              s.assisted_reps,
              s.partial_reps,
              s.rpe,
              currentExercise.concentric,
              currentExercise.shortening_pause,
              currentExercise.eccentric,
              currentExercise.lengthening_pause
            );
            let fatigue = s.fatigue;
            let localFatigue = s.localFatigue;
            if (fatigue === undefined || localFatigue === undefined) {
              const comp = calculateSetFatigueComponents(
                s.base_reps,
                s.assisted_reps,
                s.partial_reps,
                s.rpe,
                currentExercise.concentric,
                currentExercise.shortening_pause,
                currentExercise.eccentric,
                currentExercise.lengthening_pause,
                exFat,
                exLc,
                tuts,
                setIdx,
                currentExercise.rest_seconds,
                isDsCont,
                exStretch,
                exIso
              );
              if (fatigue === undefined) fatigue = comp.systemic;
              if (localFatigue === undefined) localFatigue = comp.local;
            }
            prevDsId = s.dropsetId || null;
            const totalTut = tuts.reduce((sum, val) => sum + val, 0);
            const effectiveTut = computeEffectiveTut(tuts, s.base_reps, s.rpe);
            return {
              ...s,
              tuts,
              totalTut,
              effectiveTut,
              fatigue,
              localFatigue
            };
          });

          currentExercise.weeks.push({
            week_num: currentWeek,
            date: null,
            sets: parsedSets,
            skipped: false,
            raw_line: line,
            lineIndex: i
          });
          currentWeek++;
        }
      } else {
        if (
          isDateLine(lineNoCommentTrim) ||
          (!line.includes('|') && /^[A-Za-zÀ-ÖØ-öø-ÿ0-9 _-]{1,32}:\s+/.test(line))
        ) {
          continue;
        }
        // Exercise header
        const matchedObj = matchExercise(line, localExercises);
        if (matchedObj) {
          const [c, s_pause, e, l] = parseTempoFromLine(line);
          currentExercise = {
            exercise_obj: matchedObj,
            raw_name: line,
            session: currentSession,
            rest_seconds: parseRestTime(line),
            concentric: c,
            shortening_pause: s_pause,
            eccentric: e,
            lengthening_pause: l,
            is_unilateral: Boolean(matchedObj.is_unilateral) || parseUnilateralFromLine(line),
            weeks: [],
            startLine: i
          };
          workoutData.push(currentExercise);
          currentWeek = 1;
        } else if (line.includes('|')) {
          currentExercise = null;
        }
      }
    } catch (e) {
      console.error(`Error parsing line: "${line}"`, e);
    }
  }

  for (const ex of workoutData) {
    const datesForSession = sessionDates.get(ex.session);
    if (!datesForSession || datesForSession.length === 0) continue;
    for (const wk of ex.weeks) {
      wk.date = datesForSession[wk.week_num - 1]?.date ?? null;
    }
    let nextWk = ex.weeks.length > 0 ? ex.weeks[ex.weeks.length - 1].week_num + 1 : 1;
    while (nextWk - 1 < datesForSession.length && datesForSession[nextWk - 1].skipped) {
      const slot = datesForSession[nextWk - 1];
      ex.weeks.push({
        week_num: nextWk,
        date: null,
        sets: [],
        skipped: true,
        raw_line: slot.rawLine,
        lineIndex: slot.lineIndex,
      });
      nextWk++;
    }
  }

  return workoutData;
}

const getMagnitude = (val) => {
  if (typeof val === 'number') return val;
  if (val && typeof val.magnitude === 'number') return val.magnitude;
  return 0.0;
};

function resolveExerciseDistrSum(ex, targetMacro, targetSub) {
  const distr = ex.muscles_distr;
  if (targetSub) {
    return targetSub in distr ? getMagnitude(distr[targetSub]) : null;
  }
  if (targetMacro) {
    let found = false;
    let sum = 0.0;
    for (const sub in distr) {
      if (MUSCLES[sub] === targetMacro) {
        found = true;
        sum += getMagnitude(distr[sub]);
      }
    }
    return found ? sum : null;
  }
  return 1.0;
}

function accumulateWeekSetMetrics(wEx, wData, distrSum) {
  if (wData.skipped || !wData.sets || wData.sets.length === 0) return null;
  const ex = wEx.exercise_obj;
  const exStretch = computeExerciseStretchFraction(ex);
  const exRest = wEx.rest_seconds ?? 120;
  const isUnilat = Boolean(wEx.is_unilateral || ex.is_unilateral);
  let vol = 0.0;
  let ton = 0.0;
  let effTon = 0.0;
  let weightedTon = 0.0;
  let weightedEffTon = 0.0;
  let totalFat = 0.0;
  let totalLocFat = 0.0;
  let effRepsSum = 0.0;
  let totalTut = 0.0;
  let effectiveTut = 0.0;
  let sets = 0.0;
  let leftSets = 0.0;
  let rightSets = 0.0;
  let prevDsId = null;

  for (let setIdx = 0; setIdx < wData.sets.length; setIdx++) {
    const s = wData.sets[setIdx];
    const [stimMult, workMult, sysMult] = getSetMultipliers(isUnilat, s.side || null);
    const isDsCont = Boolean(s.dropsetId && s.dropsetId === prevDsId);
    const reps = s.totalReps !== undefined ? s.totalReps : (s.base_reps + s.assisted_reps * COEFF_ASSISTED + s.partial_reps * COEFF_PARTIAL);
    const clampedRpe = Math.min(10.0, Math.max(0.0, s.rpe ?? 9.0));
    const setEffReps = s.effectiveReps !== undefined
      ? s.effectiveReps
      : (Math.min(s.base_reps, Math.max(0, clampedRpe - 4.0)) + s.assisted_reps * COEFF_ASSISTED + s.partial_reps * COEFF_PARTIAL);
    vol += reps * stimMult * distrSum;

    const actualLoad = (s.load * ex.load_multiplier) + ex.load_offset;
    ton += actualLoad * reps * workMult * distrSum;
    effTon += actualLoad * setEffReps * workMult * distrSum;
    weightedTon += actualLoad * reps * workMult * distrSum * ex.load_coeff;
    weightedEffTon += actualLoad * setEffReps * workMult * distrSum * ex.load_coeff;

    let setFat = s.fatigue;
    let setLocFat = s.localFatigue;
    if (setFat === undefined || setLocFat === undefined) {
      const comp = calculateSetFatigueComponents(
        s.base_reps,
        s.assisted_reps,
        s.partial_reps,
        clampedRpe,
        wEx.concentric,
        wEx.shortening_pause,
        wEx.eccentric,
        wEx.lengthening_pause,
        ex.fatigue,
        ex.load_coeff,
        s.tuts,
        setIdx,
        exRest,
        isDsCont,
        exStretch,
        Boolean(ex.is_isolation)
      );
      if (setFat === undefined) setFat = comp.systemic;
      if (setLocFat === undefined) setLocFat = comp.local;
    }
    prevDsId = s.dropsetId || null;
    totalFat += setFat * sysMult * distrSum;
    totalLocFat += setLocFat * stimMult * distrSum;
    effRepsSum += setEffReps * stimMult * distrSum;

    let setTotalTut = s.totalTut;
    let setEffTut = s.effectiveTut;
    if (setTotalTut === undefined) {
      const tuts = (s.tuts && s.tuts.length > 0) ? s.tuts : calculateSetTuts(
        s.base_reps,
        s.assisted_reps,
        s.partial_reps,
        clampedRpe,
        wEx.concentric,
        wEx.shortening_pause,
        wEx.eccentric,
        wEx.lengthening_pause
      );
      setTotalTut = tuts.reduce((sum, val) => sum + val, 0);
      setEffTut = computeEffectiveTut(tuts, s.base_reps, clampedRpe);
    }
    totalTut += (setTotalTut || 0) * workMult * distrSum;
    effectiveTut += (setEffTut || 0) * workMult * distrSum;
    sets += stimMult * distrSum;
    if (s.side !== 'R') leftSets += 1.0 * distrSum;
    if (s.side !== 'L') rightSets += 1.0 * distrSum;
  }

  if (vol <= 0) return null;
  return {
    volume: vol,
    tonnage: ton,
    effectiveTonnage: effTon,
    weightedTonnage: weightedTon,
    effectiveWeightedTonnage: weightedEffTon,
    fatigue: totalFat,
    localFatigue: totalLocFat,
    effectiveReps: effRepsSum,
    totalTut,
    effectiveTut,
    sets,
    leftSets,
    rightSets
  };
}

export function calculateMetrics(workoutData, targetSession, targetWeek, targetMacro, targetSub) {
  const results = [];
  for (const wEx of workoutData) {
    if (targetSession !== null && targetSession !== undefined && wEx.session !== targetSession) continue;
    const ex = wEx.exercise_obj;
    const distrSum = resolveExerciseDistrSum(ex, targetMacro, targetSub);
    if (distrSum === null) continue;

    for (const wData of wEx.weeks) {
      if (targetWeek !== null && targetWeek !== undefined && wData.week_num !== targetWeek) continue;
      const m = accumulateWeekSetMetrics(wEx, wData, distrSum);
      if (m) {
        results.push({
          session: wEx.session,
          name: ex.name,
          week: wData.week_num,
          ...m
        });
      }
    }
  }
  return results;
}

/** Single-pass weekly aggregation for Dashboard to avoid O(W * N) rescans. */
export function calculateMetricsByWeek(workoutData, targetSession, weeksList, targetMacro, targetSub) {
  if (!weeksList || weeksList.length === 0) return new Map();
  const buckets = new Map();
  for (const w of weeksList) {
    buckets.set(w, {
      volume: 0,
      tonnage: 0,
      effectiveTonnage: 0,
      weightedTonnage: 0,
      effectiveWeightedTonnage: 0,
      fatigue: 0,
      localFatigue: 0,
      effectiveReps: 0,
      totalTut: 0,
      effectiveTut: 0,
      sets: 0
    });
  }

  for (const wEx of workoutData) {
    if (targetSession !== null && targetSession !== undefined && wEx.session !== targetSession) continue;
    const distrSum = resolveExerciseDistrSum(wEx.exercise_obj, targetMacro, targetSub);
    if (distrSum === null) continue;

    for (const wData of wEx.weeks) {
      const bucket = buckets.get(wData.week_num);
      if (!bucket) continue;
      const m = accumulateWeekSetMetrics(wEx, wData, distrSum);
      if (!m) continue;
      bucket.volume += m.volume;
      bucket.tonnage += m.tonnage;
      bucket.effectiveTonnage += m.effectiveTonnage;
      bucket.weightedTonnage += m.weightedTonnage;
      bucket.effectiveWeightedTonnage += m.effectiveWeightedTonnage;
      bucket.fatigue += m.fatigue;
      bucket.localFatigue += m.localFatigue;
      bucket.effectiveReps += m.effectiveReps;
      bucket.totalTut += m.totalTut;
      bucket.effectiveTut += m.effectiveTut;
      bucket.sets += m.sets;
    }
  }

  return buckets;
}
