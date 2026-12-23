import defaultExercises from './defaultExercises.json';
import { expandParametricExercisesForSolver } from './benchAngleModel';
import { bezierArea, bezierPartialFraction, solveBezierY, validateBezierProfile } from './components/helpers';
import {
    MUSCLES,
    FATIGUE_RIR_DECAY,
    FATIGUE_TUT_EXP,
    FATIGUE_SYS_EXP,
    FATIGUE_SYS_SCALE,
    FATIGUE_BETA_PART_SYS,
    FATIGUE_REST_AMP,
    FATIGUE_REST_TAU,
    FATIGUE_SET_ACC,
} from './parser';

const COEFF_PARTIAL = 0.33;
const SOLVER_RIR_DENOM = 1.0 - Math.exp(-FATIGUE_RIR_DECAY);
const SOLVER_PART_SYS_SCALE = FATIGUE_BETA_PART_SYS * Math.pow(0.5, FATIGUE_TUT_EXP);

// --- TARGET CURVES GENERATORS ---
function getTargetCurve(curveType, resolution = 50) {
    const t = Array.from({ length: resolution }, (_, i) => i / (resolution - 1));
    if (curveType === 'constant') {
        return new Float64Array(resolution).fill(1);
    } else if (curveType === 'sigmoid') {
        const raw = t.map(v => 1.0 / (1.0 + Math.exp(-10.0 * (v - 0.5))));
        const maxVal = Math.max(...raw);
        return new Float64Array(raw.map(v => v / maxVal));
    } else if (curveType === 'inv_sigmoid') {
        const raw = t.map(v => 1.0 / (1.0 + Math.exp(10.0 * (v - 0.5))));
        const maxVal = Math.max(...raw);
        return new Float64Array(raw.map(v => v / maxVal));
    } else if (curveType === 'linear') {
        return new Float64Array(t.map(v => 1 - v));
    } else {
        return new Float64Array(resolution).fill(1);
    }
}

// --- BEZIER CURVE CALCULATION ---
function getBezierCurve(rawProf, resolution = 50) {
    const prof = typeof rawProf === 'number'
        ? { x0: 0.0, y0: 1.0, x1: 0.33, y1: 1.0, x2: 0.66, y2: 1.0, x3: 1.0, y3: 1.0, magnitude: rawProf }
        : rawProf;

    const area = bezierArea(prof.x0, prof.y0, prof.x1, prof.y1, prof.x2, prof.y2, prof.x3, prof.y3);
    if ((prof.magnitude ?? 0) < 0) {
        throw new RangeError(`Negative Bezier magnitude: ${prof.magnitude}`);
    }

    const res = new Float64Array(resolution);
    if (area > 0) {
        const scale = prof.magnitude / area;
        for (let i = 0; i < resolution; i++) {
            const targetX = i / (resolution - 1);
            res[i] = solveBezierY(targetX, prof.x0, prof.y0, prof.x1, prof.y1, prof.x2, prof.y2, prof.x3, prof.y3) * scale;
        }
    }
    return res;
}

function setTuts(baseReps, partialReps, rpe) {
    let totalTut = 0.0;
    let effTut = 0.0;
    if (baseReps > 0) {
        const effBase = Math.min(baseReps, Math.max(0.0, rpe - 4.0));
        const fullEff = Math.floor(effBase);
        const frac = effBase - fullEff;
        const startIdx = Math.max(0, baseReps - fullEff);
        const baseRir = 10.0 - rpe;

        for (let j = 0; j < baseReps; j++) {
            const rir = baseRir + (baseReps - 1 - j);
            let slowdown;
            if (rir < 1.0) slowdown = 1.60;
            else if (rir < 2.0) slowdown = 1.00;
            else if (rir < 3.0) slowdown = 0.60;
            else if (rir < 4.0) slowdown = 0.35;
            else if (rir < 5.0) slowdown = 0.15;
            else slowdown = 0.0;

            const repTut = 3.0 + slowdown;
            totalTut += repTut;
            if (j >= startIdx) {
                effTut += repTut;
            } else if (frac > 0.0 && j === startIdx - 1) {
                effTut += frac * repTut;
            }
        }
    }
    if (partialReps > 0) {
        const partTut = 1.5 * partialReps;
        totalTut += partTut;
        effTut += partTut;
    }
    return [totalTut, effTut];
}

// --- REST CALCULATOR ---
function restSecondsFromFatigue(fatigue) {
    let mins;
    if (fatigue <= 2.0) {
        mins = 1.0;
    } else if (fatigue <= 7.0) {
        mins = 1.0 + (fatigue - 2.0) * (2.0 / 5.0);
    } else {
        const cappedFatigue = Math.min(10.0, fatigue);
        mins = 3.0 + (cappedFatigue - 7.0) * (0.5 / 3.0);
    }
    const roundedMins = Math.round(mins * 2) / 2;
    return roundedMins * 60.0;
}

export function calculateRest(fatigue) {
    const roundedMins = restSecondsFromFatigue(fatigue) / 60.0;
    if (roundedMins === Math.floor(roundedMins)) {
        return `${Math.floor(roundedMins)}'`;
    } else {
        return `${Math.floor(roundedMins)}'30"`;
    }
}

function setSystemicFatigue(baseReps, partialReps, rpe, exFatigue, setIndex = 0, restSeconds = 120.0) {
    const rpeC = Math.min(10.0, Math.max(0.0, rpe));
    let eff = 0.0;
    if (baseReps > 0) {
        eff += Math.exp(-FATIGUE_RIR_DECAY * (10.0 - rpeC)) *
            ((1.0 - Math.exp(-FATIGUE_RIR_DECAY * baseReps)) / SOLVER_RIR_DENOM);
    }
    if (partialReps > 0) {
        eff += partialReps * SOLVER_PART_SYS_SCALE;
    }
    const idx = Math.max(0, Math.trunc(setIndex || 0));
    const rhoRest = idx > 0
        ? (1.0 + FATIGUE_REST_AMP * Math.exp(-Math.max(0.0, restSeconds) / FATIGUE_REST_TAU))
        : 1.0;
    const setAcc = 1.0 + FATIGUE_SET_ACC * idx;
    const sSys = Math.pow(Math.max(0.0, exFatigue) / 5.0, FATIGUE_SYS_EXP);
    return FATIGUE_SYS_SCALE * sSys * eff * rhoRest * setAcc;
}

// --- CLASSES ---
class ScheduledSet {
    constructor(baseReps, partialReps, rpe) {
        this.base_reps = baseReps;
        this.partial_reps = partialReps;
        this.rpe = rpe;
    }
    
    get total_reps() {
        return this.base_reps + this.partial_reps * COEFF_PARTIAL;
    }
    
    get effective_reps() {
        const effBase = Math.min(this.base_reps, Math.max(0.0, this.rpe - 4.0));
        return effBase + this.partial_reps * COEFF_PARTIAL;
    }
    
    clone() {
        return new ScheduledSet(this.base_reps, this.partial_reps, this.rpe);
    }
}

class ScheduledExercise {
    constructor(exercise) {
        this.exercise = exercise;
        this.sets = [];
    }
    
    clone() {
        const cloned = new ScheduledExercise(this.exercise);
        cloned.sets = this.sets.map(s => s.clone());
        return cloned;
    }
}

class WorkoutState {
    constructor(days) {
        this.days = Array.from({ length: days }, () => []);
    }
}

// --- UTILS ---
function randomInt(min, max) {
    return Math.floor(Math.random() * (max - min + 1)) + min;
}

function randomChoice(arr) {
    return arr[Math.floor(Math.random() * arr.length)];
}

// --- MAIN SOLVER ---
export class WorkoutSolver {
    constructor(config, db = defaultExercises) {
        const defaultWeights = {
            curve: 0.30,
            vol: 0.15,
            ton: 0.10,
            tut: 0.10,
            distr: 0.15,
            variety: 0.10,
            balance: 0.10
        };
        const defaultTargetRatios = {
            vol: 0.70,
            ton: 0.70,
            tut: 0.74
        };
        this.config = {
            days: 4,
            min_sets: 2,
            max_sets: 5,
            min_reps: 6,
            max_reps: 15,
            min_ex: 4,
            max_ex: 8,
            calibration_steps: 500,
            muscle_targets: {},
            ...config,
            weights: { ...defaultWeights, ...(config?.weights || {}) },
            target_ratios: { ...defaultTargetRatios, ...(config?.target_ratios || {}) },
            volume_dist: {
                macros: { ...(config?.volume_dist?.macros || {}) },
                subs: { ...(config?.volume_dist?.subs || {}) }
            }
        };

        if (!Array.isArray(db) || db.length === 0) {
            throw new RangeError('Exercise database cannot be empty');
        }

        if (!Number.isFinite(this.config.days) || this.config.days < 1) {
            throw new RangeError(`days must be >= 1, got ${this.config.days}`);
        }
        if (!Number.isFinite(this.config.min_ex) || !Number.isFinite(this.config.max_ex) || this.config.min_ex < 1 || this.config.max_ex < this.config.min_ex) {
            throw new RangeError(`Invalid min_ex/max_ex: ${this.config.min_ex}, ${this.config.max_ex}`);
        }
        if (!Number.isFinite(this.config.min_sets) || !Number.isFinite(this.config.max_sets) || this.config.min_sets < 1 || this.config.max_sets < this.config.min_sets) {
            throw new RangeError(`Invalid min_sets/max_sets: ${this.config.min_sets}, ${this.config.max_sets}`);
        }
        if (!Number.isFinite(this.config.min_reps) || !Number.isFinite(this.config.max_reps) || this.config.min_reps < 1 || this.config.max_reps < this.config.min_reps) {
            throw new RangeError(`Invalid min_reps/max_reps: ${this.config.min_reps}, ${this.config.max_reps}`);
        }

        for (const [wKey, wVal] of Object.entries(this.config.weights || {})) {
            const fw = Number(wVal);
            if (typeof wVal === 'boolean' || !Number.isFinite(fw) || fw < 0.0) {
                throw new RangeError(`Weight '${wKey}' must be finite and >= 0, got ${wVal}`);
            }
        }
        for (const [rKey, rVal] of Object.entries(this.config.target_ratios || {})) {
            const fr = Number(rVal);
            if (typeof rVal === 'boolean' || !Number.isFinite(fr) || fr < 0.0 || fr > 1.0) {
                throw new RangeError(`Target ratio '${rKey}' must be in [0, 1], got ${rVal}`);
            }
        }

        if (this.config.iterations !== undefined) {
            const rawIter = Number(this.config.iterations);
            this.config.iterations = Number.isFinite(rawIter) ? Math.min(Math.max(0, Math.floor(rawIter)), 100000) : 10000;
        }

        this.resolution = 50;

        // Expand angle-parametric exercises into representative discrete bench angles, then deduplicate by name
        const expandedDb = expandParametricExercisesForSolver(db);
        const seenNames = new Map();
        for (const ex of expandedDb) {
            seenNames.set(ex.name, ex);
        }
        const uniqueDb = Array.from(seenNames.values());

        // Clone exercises and enforce partition-of-unity on muscles_distr without mutating caller DB
        this.db = uniqueDb.map(ex => {
            const fatigue = Number(ex.fatigue ?? 5.0);
            const loadCoeff = Number(ex.load_coeff ?? 0.5);
            const loadMult = Number(ex.load_multiplier ?? 1.0);
            const loadOffset = Number(ex.load_offset ?? 0.0);
            if (![fatigue, loadCoeff, loadMult, loadOffset].every(Number.isFinite)) {
                throw new RangeError(`Non-finite scalar parameter in Exercise '${ex.name}'`);
            }
            if (fatigue < 0.0) {
                throw new RangeError(`Exercise fatigue must be >= 0, got ${fatigue}`);
            }
            if (loadCoeff < 0.0) {
                throw new RangeError(`Exercise load_coeff must be >= 0, got ${loadCoeff}`);
            }
            if (loadMult <= 0.0) {
                throw new RangeError(`Exercise load_multiplier must be > 0, got ${loadMult}`);
            }
            const rawDistr = ex.muscles_distr || {};
            const clonedDistr = {};
            let totalMag = 0.0;
            for (const m in rawDistr) {
                const entry = rawDistr[m];
                if (typeof entry === 'number') {
                    if (!Number.isFinite(entry) || entry < 0.0) {
                        throw new RangeError(`Invalid muscle magnitude: ${entry}`);
                    }
                    clonedDistr[m] = { x0: 0.0, y0: 1.0, x1: 0.33, y1: 1.0, x2: 0.66, y2: 1.0, x3: 1.0, y3: 1.0, magnitude: entry };
                    totalMag += entry;
                } else if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
                    const mag = Number(entry.magnitude ?? 0.0);
                    if (!Number.isFinite(mag) || mag < 0.0) {
                        throw new RangeError(`Invalid Bezier magnitude: ${mag}`);
                    }
                    const x0 = Number(entry.x0 ?? 0.0);
                    const y0 = Number(entry.y0 ?? 1.0);
                    const x1 = Number(entry.x1 ?? 0.33);
                    const y1 = Number(entry.y1 ?? 1.0);
                    const x2 = Number(entry.x2 ?? 0.66);
                    const y2 = Number(entry.y2 ?? 1.0);
                    const x3 = Number(entry.x3 ?? 1.0);
                    const y3 = Number(entry.y3 ?? 1.0);
                    validateBezierProfile(x0, y0, x1, y1, x2, y2, x3, y3, mag);
                    clonedDistr[m] = {
                        ...entry,
                        x0,
                        y0,
                        x1,
                        y1,
                        x2,
                        y2,
                        x3,
                        y3,
                        magnitude: mag
                    };
                    totalMag += mag;
                } else {
                    throw new RangeError(`Invalid muscle distribution entry for ${m}`);
                }
            }
            if (Object.keys(clonedDistr).length > 0 && totalMag <= 0.0) {
                throw new RangeError(`Muscle distribution magnitudes must sum to a positive value for ${ex.name}`);
            }
            if (totalMag > 0.0 && Math.abs(totalMag - 1.0) > 1e-12) {
                for (const m in clonedDistr) {
                    clonedDistr[m].magnitude /= totalMag;
                }
            }
            return {
                ...ex,
                fatigue,
                load_coeff: loadCoeff,
                load_multiplier: loadMult,
                load_offset: loadOffset,
                muscles_distr: clonedDistr
            };
        });

        const macroToSubs = {};
        for (const [sub, macro] of Object.entries(MUSCLES)) {
            if (!macroToSubs[macro]) macroToSubs[macro] = [];
            macroToSubs[macro].push(sub);
        }
        const macroToDbSubs = {};
        for (const ex of this.db) {
            for (const m in ex.muscles_distr) {
                const macro = MUSCLES[m];
                if (macro) {
                    if (!macroToDbSubs[macro]) macroToDbSubs[macro] = [];
                    if (!macroToDbSubs[macro].includes(m)) macroToDbSubs[macro].push(m);
                }
            }
        }

        this.target_sub_vol = {};
        const subs_dict = this.config.volume_dist.subs || {};
        if (this.config.volume_dist.macros) {
            for (const macro in this.config.volume_dist.macros) {
                const m_val = Number(this.config.volume_dist.macros[macro]);
                if (!Number.isFinite(m_val) || m_val <= 0) continue;
                const macroSubs = subs_dict[macro];
                if (macroSubs && Object.keys(macroSubs).length > 0) {
                    const subSum = Object.values(macroSubs).reduce((acc, v) => {
                        const n = Number(v);
                        return acc + (Number.isFinite(n) && n > 0 ? n : 0.0);
                    }, 0.0);
                    for (const sub in macroSubs) {
                        const n = Number(macroSubs[sub]);
                        const s_val = Number.isFinite(n) && n > 0 ? n : 0.0;
                        this.target_sub_vol[sub] = subSum > 0.0 ? (m_val / 100.0) * (s_val / subSum) : 0.0;
                    }
                } else {
                    const fallbackSubs = (macroToDbSubs[macro] && macroToDbSubs[macro].length > 0)
                        ? macroToDbSubs[macro]
                        : (macroToSubs[macro] || []);
                    if (fallbackSubs.length > 0) {
                        const share = 1.0 / fallbackSubs.length;
                        for (const sub of fallbackSubs) {
                            this.target_sub_vol[sub] = (m_val / 100.0) * share;
                        }
                    }
                }
            }
        }
        const totalTargetVol = Object.values(this.target_sub_vol).reduce((a, b) => a + b, 0.0);
        if (totalTargetVol <= 0.0) {
            this.target_sub_vol = {};
        } else if (Math.abs(totalTargetVol - 1.0) > 1e-12) {
            for (const sub in this.target_sub_vol) {
                this.target_sub_vol[sub] /= totalTargetVol;
            }
        }

        this.T_m = {};
        for (const m in this.config.muscle_targets) {
            if (macroToSubs[m] || (subs_dict[m] && Object.keys(subs_dict[m]).length > 0)) {
                const curve = getTargetCurve(this.config.muscle_targets[m], this.resolution);
                for (const sub of (macroToSubs[m] || [])) {
                    this.T_m[sub] = curve;
                }
                for (const sub in (subs_dict[m] || {})) {
                    this.T_m[sub] = curve;
                }
            }
        }
        for (const m in this.config.muscle_targets) {
            if (!macroToSubs[m] && !(subs_dict[m] && Object.keys(subs_dict[m]).length > 0)) {
                this.T_m[m] = getTargetCurve(this.config.muscle_targets[m], this.resolution);
            }
        }

        this.all_submuscles = new Set();
        this.db.forEach(ex => {
            for (const m in ex.muscles_distr) {
                this.all_submuscles.add(m);
            }
        });
        this.distr_muscles = new Set([...this.all_submuscles, ...Object.keys(this.target_sub_vol)]);

        const t_domain = Array.from({ length: this.resolution }, (_, i) => i / (this.resolution - 1));
        this.partial_mask = new Float64Array(this.resolution);
        for(let i=0; i<this.resolution; i++) this.partial_mask[i] = t_domain[i] <= 0.3333 ? 1.0 : 0.0;
        
        this.default_curve = new Float64Array(this.resolution).fill(1);
        this.scales = {};
        this.unique_ex_count = new Set(this.db.map(ex => ex.name)).size;

        // Precompute curves and stretched-ROM partial magnitudes
        this.max_ex_fatigue = Math.max(10.0, ...this.db.map(ex => Number(ex.fatigue) || 0));
        this.ex_curves = {};
        this.ex_has_area = {};
        this.ex_partial_mag = {};
        this.db.forEach(ex => {
            this.ex_curves[ex.name] = {};
            this.ex_has_area[ex.name] = {};
            this.ex_partial_mag[ex.name] = {};
            for (const m in ex.muscles_distr) {
                const prof = ex.muscles_distr[m];
                const phys = getBezierCurve(prof, this.resolution);
                this.ex_curves[ex.name][m] = phys;
                const area = bezierArea(prof.x0, prof.y0, prof.x1, prof.y1, prof.x2, prof.y2, prof.x3, prof.y3);
                this.ex_has_area[ex.name][m] = area > 0.0;
                const frac = area > 0.0
                    ? bezierPartialFraction(prof.x0, prof.y0, prof.x1, prof.y1, prof.x2, prof.y2, prof.x3, prof.y3, 0.3333)
                    : 0.0;
                this.ex_partial_mag[ex.name][m] = prof.magnitude * frac;
            }
        });

        // Pre-allocate evaluation buffers and invariant constants over all tracked/targeted muscles
        this.V_m_buffers = {};
        this.subVols = {};
        this.distr_muscles_arr = Array.from(this.distr_muscles);
        this.target_sub_vol_keys = Object.keys(this.target_sub_vol);
        this.hasTargetDistr = this.target_sub_vol_keys.length > 0;
        this.distr_muscles.forEach(m => {
            this.V_m_buffers[m] = new Float64Array(this.resolution);
            this.subVols[m] = 0.0;
        });
        this._exRestSec = new Map();
        this.db.forEach(ex => {
            this._exRestSec.set(ex.name, restSecondsFromFatigue(ex.fatigue));
        });
        this._uniqueExercises = new Set();
        this._dayExercises = new Set();
        this._dailyFatigue = new Float64Array(this.config.days);
        this._dailyVol = new Float64Array(this.config.days);
        const maxSetVol = this.config.max_reps + COEFF_PARTIAL * 6.0;
        const maxDayVol = this.config.max_ex * this.config.max_sets * maxSetVol;
        let maxExFat = 0.0;
        for (let sIdx = 0; sIdx < this.config.max_sets; sIdx++) {
            maxExFat += setSystemicFatigue(this.config.max_reps, 6, 10.0, this.max_ex_fatigue, sIdx, 60.0);
        }
        const maxDayFatigue = this.config.max_ex * maxExFat;
        this._maxVarF = (maxDayFatigue * 0.5) * (maxDayFatigue * 0.5);
        this._maxVarV = (maxDayVol * 0.5) * (maxDayVol * 0.5);
    }

    getRandomExercise() {
        return randomChoice(this.db);
    }

    generateRandomState() {
        const state = new WorkoutState(this.config.days);
        for (let d = 0; d < this.config.days; d++) {
            const numEx = randomInt(this.config.min_ex, this.config.max_ex);
            for (let i = 0; i < numEx; i++) {
                const ex = new ScheduledExercise(this.getRandomExercise());
                const numSets = randomInt(this.config.min_sets, this.config.max_sets);
                for (let s = 0; s < numSets; s++) {
                    const reps = randomInt(this.config.min_reps, this.config.max_reps);
                    const rpe = randomChoice([7.0, 8.0, 8.5, 9.0, 10.0]);
                    const partials = rpe >= 9.0 ? randomChoice([0, 0, 0, 2, 4, 6]) : 0;
                    ex.sets.push(new ScheduledSet(reps, partials, rpe));
                }
                state.days[d].push(ex);
            }
        }
        return state;
    }

    /**
     * Evaluates the fitness (cost) of a given WorkoutState (a generated program).
     * Lower cost is better. Uses seven normalized error metrics scaled by 10000.0
     * plus a 150.0 * 1000.0 penalty per same-day duplicate exercise.
     *
     * Fast SA surrogates:
     * - Load: RPE-aware normalized Epley ``(100 / (1 + 0.033 * (base_reps + max(0, 10 - rpe)))) * load_coeff``.
     * - TUT: RIR-slowdown dynamic TUT at default ``1-0-2-0`` tempo (distinct from ``E_vol``).
     * - Fatigue: O(1) closed-form v2 systemic CNS surrogate (convex ``(F_ex/5)^2.2``, RIR geometric sum, rest density, set accumulation).
     */
    evaluateWorkout(state) {
        let totalVol = 0.0, effVol = 0.0;
        let totalTon = 0.0, effTon = 0.0;
        let totalTut = 0.0, effTut = 0.0;

        const V_m = this.V_m_buffers;
        const subVols = this.subVols;
        for (let i = 0; i < this.distr_muscles_arr.length; i++) {
            const m = this.distr_muscles_arr[i];
            V_m[m].fill(0);
            subVols[m] = 0.0;
        }

        const uniqueExercises = this._uniqueExercises;
        uniqueExercises.clear();
        const dayExercises = this._dayExercises;
        let totalExercises = 0;
        let penalty = 0.0;

        const numDays = state.days.length;
        const dailyFatigue = this._dailyFatigue.length === numDays ? this._dailyFatigue : (this._dailyFatigue = new Float64Array(numDays));
        const dailyVol = this._dailyVol.length === numDays ? this._dailyVol : (this._dailyVol = new Float64Array(numDays));

        for (let d = 0; d < numDays; d++) {
            let dayFatigue = 0.0;
            let dayVol = 0.0;
            dayExercises.clear();

            for (const schedEx of state.days[d]) {
                const ex = schedEx.exercise;

                if (dayExercises.has(ex.name)) {
                    penalty += 150.0;
                }
                dayExercises.add(ex.name);
                uniqueExercises.add(ex.name);
                totalExercises++;

                let exFatigue = 0.0;
                let exBaseReps = 0.0, exPartialReps = 0.0;
                const exRestSec = this._exRestSec.get(ex.name) ?? restSecondsFromFatigue(ex.fatigue);

                for (let sIdx = 0; sIdx < schedEx.sets.length; sIdx++) {
                    const s = schedEx.sets[sIdx];
                    const sTotal = s.total_reps;
                    const sEff = s.effective_reps;

                    totalVol += sTotal;
                    effVol += sEff;
                    dayVol += sTotal;

                    const effSetReps = s.base_reps + Math.max(0.0, 10.0 - s.rpe);
                    const load = (100.0 / (1.0 + 0.033 * effSetReps)) * ex.load_coeff;
                    totalTon += sTotal * load;
                    effTon += sEff * load;

                    const [sTotTut, sEffTut] = setTuts(s.base_reps, s.partial_reps, s.rpe);
                    totalTut += sTotTut;
                    effTut += sEffTut;

                    exFatigue += setSystemicFatigue(s.base_reps, s.partial_reps, s.rpe, ex.fatigue, sIdx, exRestSec);

                    exBaseReps += s.base_reps;
                    exPartialReps += s.partial_reps;
                }

                for (const m in ex.muscles_distr) {
                    const bezierProf = ex.muscles_distr[m];
                    const baseCurve = this.ex_curves[ex.name][m];
                    const vmCurve = V_m[m];
                    
                    for (let i = 0; i < this.resolution; i++) {
                        vmCurve[i] += baseCurve[i] * exBaseReps;
                        if (exPartialReps > 0) {
                            vmCurve[i] += baseCurve[i] * (exPartialReps * COEFF_PARTIAL) * this.partial_mask[i];
                        }
                    }
                    if (this.ex_has_area[ex.name][m]) {
                        subVols[m] +=
                            bezierProf.magnitude * exBaseReps
                            + this.ex_partial_mag[ex.name][m] * (exPartialReps * COEFF_PARTIAL);
                    }
                }

                dayFatigue += exFatigue;
            }

            dailyFatigue[d] = dayFatigue;
            dailyVol[d] = dayVol;
        }

        // 1. Curve Error (weighted by target_sub_vol when set, or active ROM volume W_m otherwise)
        let E_curve = 0.0;
        let totalSubVol = 0.0;
        for (const m in subVols) totalSubVol += subVols[m];
        const hasTargetDistr = this.hasTargetDistr;

        if (hasTargetDistr) {
            for (const m in this.target_sub_vol) {
                const targetW = this.target_sub_vol[m];
                if (targetW <= 0.0) continue;
                const curve = V_m[m];
                let maxV = 0.0;
                if (curve) {
                    for (let i = 0; i < this.resolution; i++) {
                        if (curve[i] > maxV) maxV = curve[i];
                    }
                }
                const target = this.T_m[m] || this.default_curve;
                let sumSq = 0.0;
                if (maxV > 0.0 && curve) {
                    for (let i = 0; i < this.resolution; i++) {
                        const diff = (curve[i] / maxV) - target[i];
                        sumSq += diff * diff;
                    }
                } else {
                    for (let i = 0; i < this.resolution; i++) {
                        sumSq += target[i] * target[i];
                    }
                }
                E_curve += targetW * (sumSq / this.resolution);
            }
        } else {
            const activeMses = [];
            for (const m in V_m) {
                const curve = V_m[m];
                let maxV = 0.0;
                for (let i = 0; i < this.resolution; i++) {
                    if (curve[i] > maxV) maxV = curve[i];
                }
                if (maxV > 0.0) {
                    const target = this.T_m[m] || this.default_curve;
                    let sumSq = 0.0;
                    for (let i = 0; i < this.resolution; i++) {
                        const diff = (curve[i] / maxV) - target[i];
                        sumSq += diff * diff;
                    }
                    activeMses.push([subVols[m] || 0.0, sumSq / this.resolution]);
                }
            }
            if (activeMses.length > 0) {
                const activeTotalVol = activeMses.reduce((acc, [w]) => acc + w, 0.0);
                if (activeTotalVol > 0.0) {
                    for (const [w, mse] of activeMses) {
                        E_curve += (w / activeTotalVol) * mse;
                    }
                } else {
                    for (const [, mse] of activeMses) {
                        E_curve += mse;
                    }
                    E_curve /= activeMses.length;
                }
            }
        }

        // 2. Ratio Errors
        const vDiff = effVol / totalVol - this.config.target_ratios.vol;
        const E_vol = totalVol > 0 ? vDiff * vDiff : 0.0;
        const tonDiff = effTon / totalTon - this.config.target_ratios.ton;
        const E_ton = totalTon > 0 ? tonDiff * tonDiff : 0.0;
        const tutDiff = effTut / totalTut - this.config.target_ratios.tut;
        const E_tut = totalTut > 0 ? tutDiff * tutDiff : 0.0;

        // 3. Distribution Error
        let E_distr = 0.0;
        
        if (hasTargetDistr) {
            if (totalSubVol > 0) {
                for (const m of this.distr_muscles) {
                    const targetPct = this.target_sub_vol[m] || 0.0;
                    const actualPct = (subVols[m] || 0.0) / totalSubVol;
                    const dDiff = actualPct - targetPct;
                    E_distr += dDiff * dDiff;
                }
            } else {
                for (const m of this.distr_muscles) {
                    const targetPct = this.target_sub_vol[m] || 0.0;
                    E_distr += targetPct * targetPct;
                }
            }
            E_distr *= 0.5;
        }

        // 5. Variety Error
        let E_variety = 0.0;
        if (totalExercises > 0) {
            const varietyRatio = uniqueExercises.size / totalExercises;
            const varDiff = 1.0 - varietyRatio;
            E_variety = varDiff * varDiff;
        }

        // 6. Balance Error
        let E_balance = 0.0;
        if (numDays > 1) {
            let sumF = 0.0;
            let sumV = 0.0;
            for (let d = 0; d < numDays; d++) {
                sumF += dailyFatigue[d];
                sumV += dailyVol[d];
            }
            const meanF = sumF / numDays;
            const meanV = sumV / numDays;
            let varF = 0.0;
            let varV = 0.0;
            for (let d = 0; d < numDays; d++) {
                const df = dailyFatigue[d] - meanF;
                varF += df * df;
                const dv = dailyVol[d] - meanV;
                varV += dv * dv;
            }
            varF /= numDays;
            varV /= numDays;
            const normVarF = this._maxVarF > 0 ? varF / this._maxVarF : 0.0;
            const normVarV = this._maxVarV > 0 ? varV / this._maxVarV : 0.0;

            E_balance = (normVarF + normVarV) * 0.5;
        }

        const rawMetrics = {
            curve: E_curve,
            vol: E_vol,
            ton: E_ton,
            tut: E_tut,
            distr: E_distr,
            variety: E_variety,
            balance: E_balance
        };

        const scaled = {};
        for (const k in rawMetrics) {
            let scale = this.scales[k] ?? 1.0;
            if (scale === 0.0) scale = 1e-6;
            scaled[k] = rawMetrics[k] / scale;
        }

        const moCost = 
            (this.config.weights.curve ?? 0.30) * scaled.curve +
            (this.config.weights.vol ?? 0.15) * scaled.vol +
            (this.config.weights.ton ?? 0.10) * scaled.ton +
            (this.config.weights.tut ?? 0.10) * scaled.tut +
            (this.config.weights.distr ?? 0.15) * scaled.distr +
            (this.config.weights.variety ?? 0.10) * scaled.variety +
            (this.config.weights.balance ?? 0.10) * scaled.balance;

        const cost = (moCost * 10000.0) + (penalty * 1000.0);

        if (this._return_raw) {
            return { cost, rawMetrics };
        }

        return cost;
    }

    mutateWorkout(state) {
        const newState = new WorkoutState(this.config.days);
        const d = randomInt(0, this.config.days - 1);

        for (let i = 0; i < this.config.days; i++) {
            if (i === d) {
                newState.days[i] = state.days[i].map(ex => ex.clone());
            } else {
                newState.days[i] = [...state.days[i]];
            }
        }

        const day = newState.days[d];
        const eligibleAddSet = [];
        const eligibleRemSet = [];
        const setsOnDay = [];
        const eligiblePartialSets = [];
        const maxSets = this.config.max_sets;
        const minSets = this.config.min_sets;
        for (let i = 0; i < day.length; i++) {
            const ex = day[i];
            const len = ex.sets.length;
            if (len < maxSets) eligibleAddSet.push(ex);
            if (len > minSets) eligibleRemSet.push(ex);
            for (let j = 0; j < len; j++) {
                const s = ex.sets[j];
                setsOnDay.push(s);
                if (s.rpe >= 9.0) eligiblePartialSets.push(s);
            }
        }

        const eligibleMutations = [];
        if (day.length < this.config.max_ex) eligibleMutations.push('add_ex');
        if (day.length > this.config.min_ex) eligibleMutations.push('remove_ex');
        if (day.length > 0 && this.unique_ex_count > 1) eligibleMutations.push('swap_ex');
        if (eligibleAddSet.length > 0) eligibleMutations.push('add_set');
        if (eligibleRemSet.length > 0) eligibleMutations.push('remove_set');
        if (setsOnDay.length > 0 && this.config.min_reps < this.config.max_reps) eligibleMutations.push('mut_reps');
        if (setsOnDay.length > 0) eligibleMutations.push('mut_rpe');
        if (eligiblePartialSets.length > 0) eligibleMutations.push('mut_partials');

        if (eligibleMutations.length === 0) {
            return newState;
        }

        const mType = randomChoice(eligibleMutations);
        const defaultReps = Math.max(this.config.min_reps, Math.min(this.config.max_reps, 10));

        if (mType === 'add_ex') {
            const ex = new ScheduledExercise(this.getRandomExercise());
            for (let i = 0; i < this.config.min_sets; i++) {
                ex.sets.push(new ScheduledSet(defaultReps, 0, 8.0));
            }
            day.push(ex);
        } else if (mType === 'remove_ex') {
            day.splice(randomInt(0, day.length - 1), 1);
        } else if (mType === 'swap_ex') {
            const idx = randomInt(0, day.length - 1);
            const currentExName = day[idx].exercise.name;
            let chosenEx = this.getRandomExercise();
            for (let tries = 0; tries < 8 && chosenEx.name === currentExName; tries++) {
                chosenEx = this.getRandomExercise();
            }
            if (chosenEx.name === currentExName) {
                const candidates = this.db.filter(e => e.name !== currentExName);
                if (candidates.length > 0) chosenEx = randomChoice(candidates);
            }
            const newEx = new ScheduledExercise(chosenEx);
            newEx.sets = day[idx].sets.map(s => s.clone());
            day[idx] = newEx;
        } else if (mType === 'add_set') {
            const ex = randomChoice(eligibleAddSet);
            ex.sets.push(new ScheduledSet(defaultReps, 0, 8.0));
        } else if (mType === 'remove_set') {
            const ex = randomChoice(eligibleRemSet);
            ex.sets.splice(randomInt(0, ex.sets.length - 1), 1);
        } else if (mType === 'mut_reps') {
            const s = randomChoice(setsOnDay);
            const minR = this.config.min_reps;
            const maxR = this.config.max_reps;
            const base = s.base_reps;
            const repChoices = [];
            for (const dRep of [-2, -1, 1, 2]) {
                const r = Math.max(minR, Math.min(maxR, base + dRep));
                if (r !== base && !repChoices.includes(r)) repChoices.push(r);
            }
            if (repChoices.length > 0) {
                s.base_reps = randomChoice(repChoices);
            }
        } else if (mType === 'mut_rpe') {
            const s = randomChoice(setsOnDay);
            const cur = s.rpe;
            const rpeChoices = [];
            const lo = Math.max(5.0, Math.min(10.0, cur - 0.5));
            const hi = Math.max(5.0, Math.min(10.0, cur + 0.5));
            if (lo !== cur) rpeChoices.push(lo);
            if (hi !== cur) rpeChoices.push(hi);
            if (rpeChoices.length > 0) {
                s.rpe = randomChoice(rpeChoices);
            }
            if (s.rpe < 9.0) {
                s.partial_reps = 0;
            }
        } else if (mType === 'mut_partials') {
            const s = randomChoice(eligiblePartialSets);
            const cur = s.partial_reps;
            const partialChoices = [];
            for (const p of [0, 2, 4, 6]) {
                if (p !== cur) partialChoices.push(p);
            }
            s.partial_reps = randomChoice(partialChoices);
        }

        return newState;
    }

    /**
     * Estimate metric normalization scales ``s_i = 2 * mean(E_i)`` via Monte Carlo sampling
     * over ``calibration_steps`` random states (empirical sample mean, guarded at ``1e-6``).
     */
    calibrate() {
        const rawSteps = Number(this.config.calibration_steps ?? 500);
        const steps = Number.isFinite(rawSteps) ? Math.min(Math.max(0, Math.floor(rawSteps)), 5000) : 500;
        if (steps <= 0) {
            this.scales = {};
            return;
        }

        this._return_raw = true;
        const sums = { curve: 0, vol: 0, ton: 0, tut: 0, distr: 0, variety: 0, balance: 0 };

        for (let i = 0; i < steps; i++) {
            const state = this.generateRandomState();
            const { rawMetrics } = this.evaluateWorkout(state);
            for (const k in sums) {
                sums[k] += rawMetrics[k];
            }
        }

        this._return_raw = false;
        
        for (const k in sums) {
            const meanVal = sums[k] / steps;
            this.scales[k] = meanVal * 2.0;
        }
    }

    /**
     * Runs the Simulated Annealing algorithm to find the optimal WorkoutState.
     * 
     * The algorithm starts with a random workout and a high temperature, allowing it to 
     * accept worse states to escape local minima. The temperature decays over `iterations` 
     * by `coolingRate`. At each step, a mutation (e.g. add/swap exercise, change reps) 
     * is applied and the new state is evaluated.
     */
    async solve(iterations = null, initialTemp = 50.0, coolingRate = null, progressCallback = null, shouldCancel = null) {
        const rawIter = Number(iterations ?? this.config.iterations ?? 10000);
        const effectiveIterations = Number.isFinite(rawIter)
            ? Math.min(Math.max(0, Math.floor(rawIter)), 100000)
            : 10000;
        const safeInitialTemp = (Number.isFinite(initialTemp) && initialTemp > 0) ? initialTemp : 50.0;
        if (coolingRate === null || coolingRate === undefined) {
            coolingRate = effectiveIterations > 0 ? Math.pow(0.01 / safeInitialTemp, 1.0 / effectiveIterations) : 0.995;
        } else if (!Number.isFinite(coolingRate) || coolingRate <= 0) {
            coolingRate = 0.995;
        }

        this.calibrate();

        if (shouldCancel?.()) {
            return { bestState: null, bestCost: Infinity, cancelled: true };
        }

        let currentState = this.generateRandomState();
        let currentCost = this.evaluateWorkout(currentState);

        let bestState = currentState;
        let bestCost = currentCost;

        let T = safeInitialTemp;

        for (let i = 0; i < effectiveIterations; i++) {
            const neighbor = this.mutateWorkout(currentState);
            const neighborCost = this.evaluateWorkout(neighbor);

            if (neighborCost < currentCost) {
                currentState = neighbor;
                currentCost = neighborCost;
                if (neighborCost < bestCost) {
                    bestState = neighbor;
                    bestCost = neighborCost;
                }
            } else {
                const delta = neighborCost - currentCost;
                if (T > 0 && Math.random() < Math.exp(-delta / T)) {
                    currentState = neighbor;
                    currentCost = neighborCost;
                }
            }

            T *= coolingRate;

            if (i % 500 === 0) {
                if (shouldCancel?.()) {
                    return { bestState, bestCost, cancelled: true };
                }
                if (progressCallback) {
                    progressCallback({
                        iteration: i,
                        total: effectiveIterations,
                        temp: T,
                        currentCost,
                        bestCost
                    });
                }
                await new Promise(resolve => setTimeout(resolve, 0));
                if (shouldCancel?.()) {
                    return { bestState, bestCost, cancelled: true };
                }
            }
        }

        return { bestState, bestCost };
    }
}
