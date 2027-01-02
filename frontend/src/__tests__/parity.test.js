import { describe, it, expect } from 'vitest';
import defaultExercises from '../defaultExercises.json';
import { bezierArea, bezierPartialFraction, solveBezierY } from '../components/helpers';
import { WorkoutSolver, calculateRest } from '../solver';
import {
  calculateMetrics,
  calculateMetricsByWeek,
  calculateSetTuts,
  calculateSetFatigue,
  calculateSetFatigueComponents,
  computeExerciseStretchFraction,
  getExercisesWithOverrides,
  matchExercise,
  parseLine,
  parseLogbook,
  FATIGUE_RIR_DECAY,
  FATIGUE_TUT_REF,
  FATIGUE_TUT_EXP,
  FATIGUE_SYS_EXP,
  FATIGUE_SYS_SCALE,
  FATIGUE_LOC_SCALE,
  FATIGUE_MET_FLOOR,
  FATIGUE_BETA_ASS_SYS,
  FATIGUE_BETA_ASS_LOC,
  FATIGUE_BETA_PART_SYS,
  FATIGUE_BETA_PART_LOC,
  FATIGUE_REST_AMP,
  FATIGUE_REST_TAU,
  FATIGUE_SET_ACC,
  FATIGUE_STRETCH_WEIGHT,
  FATIGUE_ISO_BONUS,
} from '../parser';

describe('Mathematical invariants and frontend/solver parity', () => {
  it('enforces strict 0 <= x0 < x1 < x2 < x3 <= 1 and y >= 0 across all default exercises', () => {
    for (const ex of defaultExercises) {
      for (const prof of Object.values(ex.muscles_distr)) {
        expect(prof.x0).toBeGreaterThanOrEqual(0);
        expect(prof.x0).toBeLessThan(prof.x1);
        expect(prof.x1).toBeLessThan(prof.x2);
        expect(prof.x2).toBeLessThan(prof.x3);
        expect(prof.x3).toBeLessThanOrEqual(1);
        expect(Math.min(prof.y0, prof.y1, prof.y2, prof.y3)).toBeGreaterThanOrEqual(0);
      }
    }
  });

  it('rejects non-monotone, out-of-domain, or negative-y Bezier profiles', () => {
    expect(() => solveBezierY(0.5, 0.4, 1, 0.33, 0.8, 0.66, 0.4, 0.6, 0.1)).toThrow(RangeError);
    expect(() => solveBezierY(0.5, -0.1, 0, 0.3, 0.5, 0.6, 0.8, 1.0, 1.0)).toThrow(RangeError);
    expect(() => solveBezierY(0.5, 0.1, 0, 0.3, -0.2, 0.6, 0.8, 0.9, 1.0)).toThrow(RangeError);
    const badDb = [
      {
        name: 'BadEx',
        fatigue: 5,
        load_coeff: 0.5,
        load_multiplier: 1,
        load_offset: 0,
        is_isolation: true,
        muscles_distr: {
          Erectors: { x0: 0.4, y0: 1, x1: 0.33, y1: 0.8, x2: 0.66, y2: 0.4, x3: 0.6, y3: 0.1, magnitude: 1 }
        }
      }
    ];
    expect(() => new WorkoutSolver({}, badDb)).toThrow(RangeError);
  });

  it('matches exact 3-point Gauss-Legendre area normalization across solver and dashboard', () => {
    const solver = new WorkoutSolver({ calibration_steps: 0 }, defaultExercises);

    for (const [exName, muscle] of [['LR', 'Lateral Deltoid'], ['Deadlift', 'Erectors'], ['RDL', 'Erectors']]) {
      const ex = defaultExercises.find((e) => e.name === exName);
      const prof = ex.muscles_distr[muscle];
      const solverCurve = solver.ex_curves[exName][muscle];

      // Physical ROM support: zero outside [x0, x3]
      const resolution = 50;
      for (let i = 0; i < resolution; i++) {
        const x = i / (resolution - 1);
        if (x < prof.x0 || x > prof.x3) {
          expect(solverCurve[i]).toBe(0);
        }
      }

      // Dashboard-style GL3 normalization matches solver exactly
      const area = bezierArea(prof.x0, prof.y0, prof.x1, prof.y1, prof.x2, prof.y2, prof.x3, prof.y3);
      const scale = prof.magnitude / area;
      const midIdx = Math.round(0.5 * (resolution - 1));
      const dashAtMid = solveBezierY(midIdx / (resolution - 1), prof.x0, prof.y0, prof.x1, prof.y1, prof.x2, prof.y2, prof.x3, prof.y3) * scale;
      expect(solverCurve[midIdx]).toBeCloseTo(dashAtMid, 12);
      expect(solverCurve[midIdx]).toBe(dashAtMid);
    }
  });

  it('evaluates v2 two-compartment fatigue continuously across high RIR reps', () => {
    const tuts = calculateSetTuts(15, 0, 0, 5.0, 1.0, 0.0, 2.0, 0.0);
    const { systemic, local } = calculateSetFatigueComponents(15, 0, 0, 5.0, 1.0, 0.0, 2.0, 0.0, 1.0, 1.0, tuts);
    const fat = calculateSetFatigue(15, 0, 0, 5.0, 1.0, 0.0, 2.0, 0.0, 1.0, 1.0, tuts);
    let effSys = 0;
    let effLoc = 0;
    for (let j = 0; j < 15; j++) {
      const rir = (10.0 - 5.0) + (14 - j);
      const gRir = Math.exp(-FATIGUE_RIR_DECAY * rir);
      const tauScale = Math.pow(tuts[j] / FATIGUE_TUT_REF, FATIGUE_TUT_EXP);
      effSys += gRir * tauScale;
      effLoc += (gRir + FATIGUE_MET_FLOOR) * tauScale;
    }
    const expectedSys = FATIGUE_SYS_SCALE * Math.pow(1.0 / 5.0, FATIGUE_SYS_EXP) * effSys;
    const expectedLoc = FATIGUE_LOC_SCALE * (1.0 + FATIGUE_STRETCH_WEIGHT * 0.3333) * effLoc;
    expect(fat).toBeCloseTo(expectedSys, 9);
    expect(systemic).toBeCloseTo(expectedSys, 9);
    expect(local).toBeCloseTo(expectedLoc, 9);
  });

  it('keeps JS zero-scale guard active, clamps mutated reps, and matches rest rounding', () => {
    const solver = new WorkoutSolver({ days: 1, min_reps: 12, max_reps: 20, calibration_steps: 5 }, defaultExercises);
    solver.calibrate();
    // days=1 => scales.balance is 0.0; evaluateWorkout must guard to 1e-6 (not 1.0) and remain finite
    expect(solver.scales.balance).toBe(0);
    expect(solver.scales.distr).toBe(0);
    let state = solver.generateRandomState();
    for (let i = 0; i < 100; i++) {
      state = solver.mutateWorkout(state);
      for (const ex of state.days[0]) {
        for (const s of ex.sets) {
          expect(s.base_reps).toBeGreaterThanOrEqual(12);
          expect(s.base_reps).toBeLessThanOrEqual(20);
        }
      }
    }
    expect(Number.isFinite(solver.evaluateWorkout(state))).toBe(true);
    expect(calculateRest(8.5)).toBe("3'30\"");
  });

  it('filters session 0, computes fallback TUTs in calculateMetrics, and normalizes simplex targets', () => {
    const log = "LR | 2' | 1-0-2-0\n10.. 10@9\n# 1\nLR | 2' | 1-0-2-0\n10.. 8@9\n";
    const parsed = parseLogbook(log, defaultExercises);
    // Strip precomputed TUTs from session 0 to test fallback parity
    delete parsed[0].weeks[0].sets[0].totalTut;
    delete parsed[0].weeks[0].sets[0].effectiveTut;
    const m0 = calculateMetrics(parsed, 0, null, null, null);
    expect(m0).toHaveLength(1);
    expect(m0[0].session).toBe(0);
    expect(m0[0].totalTut).toBeGreaterThan(0);
    expect(m0[0].effectiveTut).toBeGreaterThan(0);

    const solver = new WorkoutSolver({
      days: 1,
      calibration_steps: 0,
      volume_dist: {
        macros: { Chest: 40, Shoulders: 10 },
        subs: { Chest: { 'Sternal Head': 100 }, Shoulders: { 'Lateral Deltoid': 100 } }
      }
    }, defaultExercises);
    const targetSum = Object.values(solver.target_sub_vol).reduce((a, b) => a + b, 0);
    expect(targetSum).toBeCloseTo(1.0, 12);
    expect(solver.target_sub_vol['Sternal Head']).toBeCloseTo(0.8, 12);
  });

  it('disables calibration when calibration_steps is 0 and enforces dual bisection guard', () => {
    const solver = new WorkoutSolver({ days: 1, calibration_steps: 0 }, defaultExercises);
    solver.calibrate();
    expect(Object.keys(solver.scales)).toHaveLength(0);

    // Near x0 where x'(t) ~ 0, dual guard prevents premature y error
    const yVal = solveBezierY(1e-7, 0.0, 0.0, 1e-6, 0.0, 2e-6, 1.0, 1.0, 1.0);
    expect(Math.abs(yVal - 5.86032566e-5)).toBeLessThan(1e-6);

    // Extended rep v2 fatigue parity with Python (decoupled assisted/partial weights + sub-linear TUT)
    const tuts = calculateSetTuts(0, 2, 4, 10.0, 1.0, 0.0, 2.0, 0.0);
    const { systemic, local } = calculateSetFatigueComponents(0, 2, 4, 10.0, 1.0, 0.0, 2.0, 0.0, 2.0, 1.0, tuts);
    const fat = calculateSetFatigue(0, 2, 4, 10.0, 1.0, 0.0, 2.0, 0.0, 2.0, 1.0, tuts);
    const tauAss = Math.pow(3.0 / FATIGUE_TUT_REF, FATIGUE_TUT_EXP);
    const tauPart = Math.pow(1.5 / FATIGUE_TUT_REF, FATIGUE_TUT_EXP);
    const expectedSys = FATIGUE_SYS_SCALE * Math.pow(2.0 / 5.0, FATIGUE_SYS_EXP) * (
      2 * FATIGUE_BETA_ASS_SYS * tauAss + 4 * FATIGUE_BETA_PART_SYS * tauPart
    );
    const expectedLoc = FATIGUE_LOC_SCALE * (1.0 + FATIGUE_STRETCH_WEIGHT * 0.3333) * (
      2 * FATIGUE_BETA_ASS_LOC * tauAss + 4 * FATIGUE_BETA_PART_LOC * tauPart
    );
    expect(fat).toBeCloseTo(expectedSys, 9);
    expect(systemic).toBeCloseTo(expectedSys, 9);
    expect(local).toBeCloseTo(expectedLoc, 9);
  });

  it('computes exact stretched-ROM partial fractions, includes unrepresented targets in E_curve, and guards NaN load_offset', () => {
    const hlr = defaultExercises.find((e) => e.name === 'Hanging Leg Raises');
    const absProf = hlr.muscles_distr.Abdominals;
    const hlrFrac = bezierPartialFraction(
      absProf.x0, absProf.y0, absProf.x1, absProf.y1, absProf.x2, absProf.y2, absProf.x3, absProf.y3, 0.3333
    );
    expect(hlrFrac).toBeGreaterThan(0);
    expect(hlrFrac).toBeLessThan(0.02);

    const dl = defaultExercises.find((e) => e.name === 'Deadlift');
    const erProf = dl.muscles_distr.Erectors;
    expect(bezierPartialFraction(
      erProf.x0, erProf.y0, erProf.x1, erProf.y1, erProf.x2, erProf.y2, erProf.x3, erProf.y3, 0.3333
    )).toBe(0);

    // Unrepresented targeted muscle (Wrist Flexors) included in M_eval for E_curve
    const solver = new WorkoutSolver({
      days: 1,
      calibration_steps: 0,
      volume_dist: {
        macros: { Forearms: 50, Shoulders: 50 },
        subs: { Forearms: { 'Wrist Flexors': 100 }, Shoulders: { 'Lateral Deltoid': 100 } }
      }
    }, defaultExercises);
    const lr = defaultExercises.find((e) => e.name === 'LR');
    const st = { days: [[{ exercise: lr, sets: [{ base_reps: 10, partial_reps: 0, rpe: 9.0, total_reps: 10, effective_reps: 5 }] }]] };
    solver._return_raw = true;
    const { rawMetrics } = solver.evaluateWorkout(st);
    solver._return_raw = false;
    expect(rawMetrics.curve).toBeGreaterThan(0.5);

    // Macro-only volume_dist without subs falls back cleanly
    const macroSolver = new WorkoutSolver({
      days: 1,
      calibration_steps: 0,
      volume_dist: { macros: { Chest: 100 }, subs: {} }
    }, defaultExercises);
    const macroSum = Object.values(macroSolver.target_sub_vol).reduce((a, b) => a + b, 0);
    expect(macroSum).toBeCloseTo(1.0, 12);

    // NaN load_offset override is ignored cleanly
    const overridden = getExercisesWithOverrides('override: LR | load_offset=not_a_number', defaultExercises);
    const lrOver = overridden.find((e) => e.name === 'LR');
    expect(lrOver.load_offset).toBe(0);
  });

  it('clamps RPE > 10, resolves updated HARD_MAP aliases, and weights E_curve by target_sub_vol', () => {
    const sets = parseLine('50.. 10@12');
    expect(sets[0].rpe).toBe(10.0);
    expect(calculateSetFatigue(10, 0, 0, 12.0, 1.0, 0.0, 2.0, 0.0, 5.0)).toBeCloseTo(
      calculateSetFatigue(10, 0, 0, 10.0, 1.0, 0.0, 2.0, 0.0, 5.0),
      12
    );

    expect(matchExercise('Shoulder Press Machine', defaultExercises)?.name).toBe('Machine Shoulder Press');
    expect(matchExercise('Incl Cable Pushdown', defaultExercises)?.name).toBe('Bench 54 Pushdown');

    const solver = new WorkoutSolver({
      days: 1,
      calibration_steps: 0,
      volume_dist: { macros: { Shoulders: 100 }, subs: { Shoulders: { 'Lateral Deltoid': 100 } } }
    }, defaultExercises);
    expect(solver.config.target_ratios.tut).toBe(0.74);

    const lr = defaultExercises.find((e) => e.name === 'LR');
    const st = { days: [[{ exercise: lr, sets: [{ base_reps: 10, partial_reps: 0, rpe: 9.0, total_reps: 10, effective_reps: 5 }] }]] };
    solver._return_raw = true;
    const { rawMetrics } = solver.evaluateWorkout(st);
    solver._return_raw = false;
    const curveLd = solver.ex_curves.LR['Lateral Deltoid'];
    const maxLd = Math.max(...curveLd);
    const expectedMse = curveLd.reduce((acc, v) => acc + Math.pow(v / maxLd - 1.0, 2), 0) / curveLd.length;
    expect(rawMetrics.curve).toBeCloseTo(expectedMse, 6);
  });

  it('guards calculateRest above 10, empty tuts, missing rpe, old-prefix regex, and config.iterations', async () => {
    expect(calculateRest(15.0)).toBe("3'30\"");

    // Empty tuts array must recompute instead of returning 0
    const fatEmptyTuts = calculateSetFatigue(10, 0, 0, 9.0, 1.0, 0.0, 2.0, 0.0, 5.0, 1.0, []);
    const fatNullTuts = calculateSetFatigue(10, 0, 0, 9.0, 1.0, 0.0, 2.0, 0.0, 5.0, 1.0, null);
    expect(fatEmptyTuts).toBeCloseTo(fatNullTuts, 9);

    // Unparsed set missing rpe must default to 9.0 without producing NaN
    const lr = defaultExercises.find((e) => e.name === 'LR');
    const manualWorkout = [{
      exercise_obj: lr,
      raw_name: 'LR',
      session: 1,
      concentric: 1,
      shortening_pause: 0,
      eccentric: 2,
      lengthening_pause: 0,
      weeks: [{ week_num: 1, sets: [{ load: 10, base_reps: 10, assisted_reps: 0, partial_reps: 0 }] }]
    }];
    const m = calculateMetrics(manualWorkout, null, null, null, null);
    expect(Number.isFinite(m[0].fatigue)).toBe(true);
    expect(Number.isFinite(m[0].totalTut)).toBe(true);
    expect(Number.isFinite(m[0].effectiveTut)).toBe(true);

    // "do 10" must not be misclassified as an "old ..." log line
    const parsedNonOld = parseLogbook('# 1\nLR\ndo 10\n10.. 10\n', defaultExercises);
    expect(parsedNonOld).toHaveLength(1);
    expect(parsedNonOld[0].weeks).toHaveLength(1);

    // solve() with no args respects this.config.iterations and handles narrow-support E_curve
    const narrowDb = [{
      name: 'NarrowEx',
      fatigue: 4,
      load_coeff: 0.5,
      load_multiplier: 1,
      load_offset: 0,
      is_isolation: false,
      muscles_distr: {
        'Lateral Deltoid': { x0: 0.501, y0: 1, x1: 0.503, y1: 1, x2: 0.506, y2: 1, x3: 0.509, y3: 1, magnitude: 0.5 },
        'Sternal Head': { x0: 0.0, y0: 1, x1: 0.33, y1: 1, x2: 0.66, y2: 1, x3: 1.0, y3: 1, magnitude: 0.5 }
      }
    }];
    const narrowSolver = new WorkoutSolver({
      days: 1, min_ex: 1, max_ex: 1, calibration_steps: 0, iterations: 10,
      muscle_targets: { 'Sternal Head': 'linear' }
    }, narrowDb);
    const st = { days: [[{ exercise: narrowDb[0], sets: [{ base_reps: 10, partial_reps: 0, rpe: 9.0, total_reps: 10, effective_reps: 5 }] }]] };
    narrowSolver._return_raw = true;
    const { rawMetrics } = narrowSolver.evaluateWorkout(st);
    narrowSolver._return_raw = false;
    const expectedLinMse = Array.from({ length: 50 }, (_, i) => Math.pow(1 - (1 - i / 49), 2)).reduce((a, b) => a + b, 0) / 50;
    expect(rawMetrics.curve).toBeCloseTo(expectedLinMse, 6);

    const res = await narrowSolver.solve();
    expect(res.bestState.days[0]).toHaveLength(1);
  });

  it('normalizes subs per macro before global normalization and parses is_isolation=1', () => {
    const slv = new WorkoutSolver({
      days: 1,
      calibration_steps: 0,
      volume_dist: {
        macros: { Chest: 50, Shoulders: 50 },
        subs: { Chest: { 'Sternal Head': 40, 'Clavicular Head': 40 } }
      }
    }, defaultExercises);
    expect(slv.target_sub_vol['Sternal Head']).toBeCloseTo(0.25, 9);
    expect(slv.target_sub_vol['Clavicular Head']).toBeCloseTo(0.25, 9);

    const parsed = parseLogbook('override: LR | is_isolation=1\n# 1\nLR\n10.. 10\n', defaultExercises);
    expect(parsed[0].exercise_obj.is_isolation).toBe(true);
  });

  it('rejects NaN/Infinity in Bezier validation and clears stale scales when calibrationSteps is 0', () => {
    expect(() => solveBezierY(0.5, 0.0, 0.0, 0.3, Number.NaN, 0.6, 1.0, 1.0, 1.0)).toThrow(RangeError);
    const nanDb = [{
      name: 'NaNEx',
      fatigue: 5,
      load_coeff: 0.5,
      load_multiplier: 1,
      load_offset: 0,
      is_isolation: true,
      muscles_distr: { 'Lateral Deltoid': Number.NaN }
    }];
    expect(() => new WorkoutSolver({}, nanDb)).toThrow(RangeError);

    const solver = new WorkoutSolver({ days: 1, calibration_steps: 5 }, defaultExercises);
    solver.calibrate();
    expect(Object.keys(solver.scales).length).toBeGreaterThan(0);
    solver.config.calibration_steps = 0;
    solver.calibrate();
    expect(Object.keys(solver.scales)).toHaveLength(0);
  });

  it('converges immediately on exact dyadic roots, populates partial override coordinates, and handles old/dropset carry-forward', () => {
    expect(solveBezierY(0.5, 0.0, 0.0, 1 / 3, 1.0, 2 / 3, 1.0, 1.0, 0.0)).toBe(0.75);
    expect(solveBezierY(0.5, 0.0, 0.0, 1 / 3, 0.0, 2 / 3, 1.0, 1.0, 1.0)).toBe(0.5);
    expect(bezierPartialFraction(0.0, 0.0, 1 / 3, 0.0, 2 / 3, 1.0, 1.0, 1.0, 0.5)).toBeCloseTo(0.1875, 15);

    const overLog = [
      'override: LR | fatigue=Infinity | load_coeff=-Infinity | load_offset=Infinity',
      'override: LR | muscles_distr={"Lateral Deltoid": {"magnitude": "1.0"}}',
      'override: LR | muscles_distr=[1, 2]',
      '# 1',
      'LR',
      '10.. 10',
      'old 12..',
      '14..12..'
    ].join('\n');
    const parsed = parseLogbook(overLog, defaultExercises);
    expect(parsed).toHaveLength(1);
    expect(Number.isFinite(parsed[0].exercise_obj.fatigue)).toBe(true);
    expect(parsed[0].exercise_obj.load_offset).toBe(0);
    expect(parsed[0].exercise_obj.muscles_distr['Lateral Deltoid'].x0).toBe(0.0);
    expect(parsed[0].exercise_obj.muscles_distr['Lateral Deltoid'].magnitude).toBe(1.0);
    expect(parsed[0].weeks).toHaveLength(3);
    expect(parsed[0].weeks[1].sets[0].load).toBe(12);
    expect(parsed[0].weeks[2].sets[0].load).toBe(14);

    // Partial Bezier object in overridden DB can be passed directly into WorkoutSolver
    const overDb = getExercisesWithOverrides('override: LR | muscles_distr={"Lateral Deltoid": {"magnitude": 1.0}}', defaultExercises);
    expect(() => new WorkoutSolver({ days: 1, calibration_steps: 0 }, overDb)).not.toThrow();
    expect(() => new WorkoutSolver({}, [{ ...defaultExercises[0], fatigue: -1 }])).toThrow(RangeError);
    expect(() => new WorkoutSolver({}, [{ ...defaultExercises[0], load_multiplier: 0 }])).toThrow(RangeError);

    // Boolean or blank Bezier coordinates in override JSON must be rejected
    const lrOrig = defaultExercises.find((e) => e.name === 'LR').muscles_distr['Lateral Deltoid'];
    const badBoolOver = getExercisesWithOverrides(
      'override: LR | muscles_distr={"Lateral Deltoid": {"x0": true, "magnitude": 1.0}}',
      defaultExercises
    );
    expect(badBoolOver.find((e) => e.name === 'LR').muscles_distr['Lateral Deltoid'].x0).toBe(lrOrig.x0);
    const badBlankOver = getExercisesWithOverrides(
      'override: LR | muscles_distr={"Lateral Deltoid": {"x1": " ", "magnitude": 1.0}}',
      defaultExercises
    );
    expect(badBlankOver.find((e) => e.name === 'LR').muscles_distr['Lateral Deltoid'].x1).toBe(lrOrig.x1);
  });

  it('enforces two-compartment v2 fatigue invariants, dropset density, and weekly localFatigue propagation', () => {
    const rdl = defaultExercises.find((e) => e.name === 'RDL');
    const tbar = defaultExercises.find((e) => e.name === 'Machine T-Bar');
    const flies = defaultExercises.find((e) => e.name === 'DB Flies');
    expect(tbar.fatigue).toBeCloseTo(5.4, 9);

    // 1. Systemic hierarchy: RDL (6 reps) > Machine T-Bar (11+3) > DB Flies (10)
    const cRdl = calculateSetFatigueComponents(
      6, 0, 0, 10.0, 1.0, 0.0, 2.0, 0.0, rdl.fatigue, 1.0, null, 0, 120.0, false,
      computeExerciseStretchFraction(rdl), rdl.is_isolation
    );
    const cTbar = calculateSetFatigueComponents(
      11, 0, 3, 10.0, 1.0, 0.0, 2.0, 0.0, tbar.fatigue, 1.0, null, 0, 120.0, false,
      computeExerciseStretchFraction(tbar), tbar.is_isolation
    );
    const cFlies = calculateSetFatigueComponents(
      10, 0, 0, 10.0, 1.0, 0.0, 2.0, 0.0, flies.fatigue, 1.0, null, 0, 120.0, false,
      computeExerciseStretchFraction(flies), flies.is_isolation
    );
    expect(cRdl.systemic).toBeGreaterThan(cTbar.systemic);
    expect(cTbar.systemic).toBeGreaterThan(cFlies.systemic);
    expect(cFlies.systemic).toBeGreaterThan(0);
    expect(cTbar.local).toBeGreaterThan(cRdl.local);

    // 2. Rest density & set accumulation
    const s0Short = calculateSetFatigueComponents(10, 0, 0, 9.0, 1.0, 0.0, 2.0, 0.0, 5.0, 1.0, null, 0, 30.0, false);
    const s0Long = calculateSetFatigueComponents(10, 0, 0, 9.0, 1.0, 0.0, 2.0, 0.0, 5.0, 1.0, null, 0, 240.0, false);
    expect(s0Short.systemic).toBeCloseTo(s0Long.systemic, 12);

    const s1Drop = calculateSetFatigueComponents(10, 0, 0, 9.0, 1.0, 0.0, 2.0, 0.0, 5.0, 1.0, null, 1, 180.0, true);
    const s1Rest60 = calculateSetFatigueComponents(10, 0, 0, 9.0, 1.0, 0.0, 2.0, 0.0, 5.0, 1.0, null, 1, 60.0, false);
    const s1Rest180 = calculateSetFatigueComponents(10, 0, 0, 9.0, 1.0, 0.0, 2.0, 0.0, 5.0, 1.0, null, 1, 180.0, false);
    expect(s1Drop.systemic).toBeGreaterThan(s1Rest60.systemic);
    expect(s1Rest60.systemic).toBeGreaterThan(s1Rest180.systemic);
    expect(s1Rest180.systemic).toBeGreaterThan(s0Long.systemic);
    expect(s1Drop.systemic / s0Long.systemic).toBeCloseTo((1.0 + FATIGUE_REST_AMP) * (1.0 + FATIGUE_SET_ACC), 12);
    expect(s1Rest60.systemic / s0Long.systemic).toBeCloseTo(
      (1.0 + FATIGUE_REST_AMP * Math.exp(-60.0 / FATIGUE_REST_TAU)) * (1.0 + FATIGUE_SET_ACC),
      12
    );

    // 3. Stretch bias & isolation affect local fatigue only
    const flatComp = calculateSetFatigueComponents(10, 0, 0, 9.0, 1.0, 0.0, 2.0, 0.0, 5.0, 1.0, null, 0, 120.0, false, 0.20, false);
    const stretchIso = calculateSetFatigueComponents(10, 0, 0, 9.0, 1.0, 0.0, 2.0, 0.0, 5.0, 1.0, null, 0, 120.0, false, 0.60, true);
    expect(flatComp.systemic).toBeCloseTo(stretchIso.systemic, 12);
    const expectedLocRatio = (
      (1.0 + FATIGUE_STRETCH_WEIGHT * 0.60) * (1.0 + FATIGUE_ISO_BONUS)
    ) / (1.0 + FATIGUE_STRETCH_WEIGHT * 0.20);
    expect(stretchIso.local / flatComp.local).toBeCloseTo(expectedLocRatio, 12);

    // 4. Parser dropset continuation + carry-forward + calculateMetrics / calculateMetricsByWeek
    const log = [
      '# 1',
      "Machine T-Bar | 2' | 1-0-2-0",
      '50/40.. 10/8@10',
      '55/45..'
    ].join('\n');
    const parsed = parseLogbook(log, defaultExercises);
    const w1Sets = parsed[0].weeks[0].sets;
    const w2Sets = parsed[0].weeks[1].sets;
    expect(w1Sets).toHaveLength(2);
    expect(w2Sets).toHaveLength(2);
    expect(w2Sets[1].fatigue).toBeCloseTo(w1Sets[1].fatigue, 12);
    expect(w2Sets[1].localFatigue).toBeCloseTo(w1Sets[1].localFatigue, 12);

    const m = calculateMetrics(parsed, null, 1, null, null);
    expect(m).toHaveLength(1);
    expect(m[0].fatigue).toBeCloseTo(w1Sets[0].fatigue + w1Sets[1].fatigue, 9);
    expect(m[0].localFatigue).toBeCloseTo(w1Sets[0].localFatigue + w1Sets[1].localFatigue, 9);

    const byWeek = calculateMetricsByWeek(parsed, null, [1, 2], null, null);
    expect(byWeek.get(1).fatigue).toBeCloseTo(m[0].fatigue, 9);
    expect(byWeek.get(1).localFatigue).toBeCloseTo(m[0].localFatigue, 9);
    expect(byWeek.get(2).fatigue).toBeCloseTo(m[0].fatigue, 9);
    expect(byWeek.get(2).localFatigue).toBeCloseTo(m[0].localFatigue, 9);

    // 5. Solver E_balance remains bounded in [0, 1]
    const solver = new WorkoutSolver({ days: 3, calibration_steps: 0 }, defaultExercises);
    const st = solver.generateRandomState();
    solver._return_raw = true;
    const { rawMetrics } = solver.evaluateWorkout(st);
    solver._return_raw = false;
    expect(rawMetrics.balance).toBeGreaterThanOrEqual(0);
    expect(rawMetrics.balance).toBeLessThanOrEqual(1);
  });

  it('handles unilateral | U header flag, DB is_unilateral without double-counting, and asymmetric L/R sets', () => {
    const logBi = "# 1\nLeg Extension | 2' | 1-0-2-1\n30.. 10\n";
    const logUni = "# 1\nLeg Extension | 2' | 1-0-2-1 | U\n30.. 10\n";
    const logSplitLR = "# 1\nLeg Extension | 2' | 1-0-2-1 | U\n30.. 10L, 10R\n";
    const logAsym = "# 1\nLeg Extension | 2' | 1-0-2-1 | U | partire dalla SX\n30.. 10, 10L\n";
    const logNative = "# 1\nSA Bayesian Curl | 2' | 1-0-2-0\n20.. 10\n";
    const logNativeDup = "# 1\nSA Bayesian Curl | 2' | 1-0-2-0 | U\n20.. 10\n";

    const mBi = calculateMetrics(parseLogbook(logBi, defaultExercises), null, 1, null, null)[0];
    const mUni = calculateMetrics(parseLogbook(logUni, defaultExercises), null, 1, null, null)[0];
    const mLR = calculateMetrics(parseLogbook(logSplitLR, defaultExercises), null, 1, null, null)[0];
    const mAsym = calculateMetrics(parseLogbook(logAsym, defaultExercises), null, 1, null, null)[0];
    const mNat = calculateMetrics(parseLogbook(logNative, defaultExercises), null, 1, null, null)[0];
    const mNatDup = calculateMetrics(parseLogbook(logNativeDup, defaultExercises), null, 1, null, null)[0];

    // Symmetric unilateral vs bilateral: 1x sets/reps/localFatigue, 2x tonnage/TUT, 1.25x systemic fatigue
    expect(mUni.sets).toBeCloseTo(mBi.sets, 9);
    expect(mUni.volume).toBeCloseTo(mBi.volume, 9);
    expect(mUni.effectiveReps).toBeCloseTo(mBi.effectiveReps, 9);
    expect(mUni.localFatigue).toBeCloseTo(mBi.localFatigue, 9);
    expect(mUni.tonnage).toBeCloseTo(mBi.tonnage * 2.0, 9);
    expect(mUni.effectiveTonnage).toBeCloseTo(mBi.effectiveTonnage * 2.0, 9);
    expect(mUni.totalTut).toBeCloseTo(mBi.totalTut * 2.0, 9);
    expect(mUni.effectiveTut).toBeCloseTo(mBi.effectiveTut * 2.0, 9);
    expect(mUni.fatigue).toBeCloseTo(mBi.fatigue * 1.25, 9);

    // Conservation on L+R split: sets, reps, tonnage, TUT match 1 symmetric unilateral set
    expect(mLR.sets).toBeCloseTo(1.0, 9);
    expect(mLR.leftSets).toBeCloseTo(1.0, 9);
    expect(mLR.rightSets).toBeCloseTo(1.0, 9);
    expect(mLR.tonnage).toBeCloseTo(mUni.tonnage, 9);
    expect(mLR.totalTut).toBeCloseTo(mUni.totalTut, 9);

    // Asymmetric 2 SX / 1 DX ("10, 10L"): 1.5 avg sets, L:2.0 / R:1.0, 3x single-limb work
    expect(mAsym.sets).toBeCloseTo(1.5, 9);
    expect(mAsym.leftSets).toBeCloseTo(2.0, 9);
    expect(mAsym.rightSets).toBeCloseTo(1.0, 9);
    expect(mAsym.tonnage).toBeCloseTo(mBi.tonnage * 3.0, 9);
    expect(mAsym.totalTut).toBeCloseTo(mBi.totalTut * 3.0, 9);

    // Native DB is_unilateral must NOT double-count when `| U` is also written
    expect(mNat.tonnage).toBeCloseTo(mNatDup.tonnage, 9);
    expect(mNat.fatigue).toBeCloseTo(mNatDup.fatigue, 9);
    expect(mNat.totalTut).toBeCloseTo(mNatDup.totalTut, 9);

    // Flex Chest Press load_multiplier=2, load_offset=16 & High Cable Rear Delt SA alias + DB
    const fcp = defaultExercises.find((e) => e.name === 'Flex Chest Press');
    expect(fcp.load_multiplier).toBe(2);
    expect(fcp.load_offset).toBe(16);
    const pc = defaultExercises.find((e) => e.name === 'Preacher Curl');
    expect(pc.load_multiplier).toBe(2);
    expect(pc.load_offset).toBe(8);
    expect(defaultExercises.find((e) => e.name === 'Cable Pronation').load_multiplier).toBe(0.5);
    expect(defaultExercises.find((e) => e.name === 'Rising').load_multiplier).toBe(0.5);
    expect(defaultExercises.find((e) => e.name === 'Cable Cupping').load_multiplier).toBe(1);
    expect(matchExercise('rear delt cavo alto', defaultExercises)?.name).toBe('SA High Cable Rear Delt');
    expect(matchExercise('high cable rear delt sa', defaultExercises)?.name).toBe('SA High Cable Rear Delt');
    expect(matchExercise('bayesian', defaultExercises)?.name).toBe('SA Bayesian Curl');
    expect(matchExercise('bayesian curl sa', defaultExercises)?.name).toBe('SA Bayesian Curl');
  });
});
