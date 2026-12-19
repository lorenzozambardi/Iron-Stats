import { describe, it, expect } from 'vitest';
import defaultExercises from '../defaultExercises.json';
import { bezierArea, validateBezierProfile } from '../components/helpers';
import { parseLogbook, matchExercise, getExercisesWithOverrides } from '../parser';
import { WorkoutSolver } from '../solver';
import {
  SM_BENCH_ANGLE_MODEL,
  SM_BENCH_MIN_ANGLE,
  SM_BENCH_MAX_ANGLE,
  SM_BENCH_SOLVER_ANGLES,
  evaluateSmBenchFunctional,
  buildSmBenchExercise,
  formatSmBenchName,
  parseSmBenchAngle,
  migrateLegacySmBenchExercises,
  musclesDistrToFormMuscles,
} from '../benchAngleModel';

describe('SM Bench continuous angle functional & parser integration', () => {
  it('consolidates legacy SM Bench and 30 SM Press entries into one parametric SM Bench in defaultExercises.json', () => {
    const smEntries = defaultExercises.filter((ex) => /\bsm\b/i.test(ex.name));
    expect(smEntries).toHaveLength(1);
    expect(smEntries[0].name).toBe('SM Bench');
    expect(smEntries[0].angle_model).toBe(SM_BENCH_ANGLE_MODEL);
    expect(defaultExercises.some((ex) => ex.name === '30 SM Press')).toBe(false);
  });

  it('satisfies strict Bezier monotonicity, [0,1] bounds, positive area, and partition of unity for every integer angle [-30..90]', () => {
    for (let angle = SM_BENCH_MIN_ANGLE; angle <= SM_BENCH_MAX_ANGLE; angle++) {
      const evaluated = evaluateSmBenchFunctional(angle);
      expect(evaluated.angle).toBe(angle);
      expect(evaluated.fatigue).toBeGreaterThan(0);
      expect(evaluated.fatigue).toBeLessThanOrEqual(10);
      expect(evaluated.load_coeff).toBeGreaterThan(0);
      expect(evaluated.load_coeff).toBeLessThan(1.5);

      const entries = Object.entries(evaluated.muscles_distr);
      expect(entries.length).toBeGreaterThanOrEqual(5);

      let magSum = 0;
      for (const [, prof] of entries) {
        validateBezierProfile(prof.x0, prof.y0, prof.x1, prof.y1, prof.x2, prof.y2, prof.x3, prof.y3, prof.magnitude);
        expect(Math.max(prof.y0, prof.y1, prof.y2, prof.y3)).toBeLessThanOrEqual(1.0);
        expect(bezierArea(prof.x0, prof.y0, prof.x1, prof.y1, prof.x2, prof.y2, prof.x3, prof.y3)).toBeGreaterThan(0.05);
        magSum += prof.magnitude;
      }
      expect(magSum).toBeCloseTo(1.0, 12);

      // Integer percentage form conversion always sums to exactly 100
      const formMuscles = musclesDistrToFormMuscles(evaluated.muscles_distr);
      const pctSum = formMuscles.reduce((sum, m) => sum + m.percentage, 0);
      expect(pctSum).toBe(100);
    }
  });

  it('reproduces literature-backed regional recruitment trends across decline, flat, incline, and overhead angles', () => {
    const mDec = evaluateSmBenchFunctional(-15).muscles_distr;
    const mFlat = evaluateSmBenchFunctional(0).muscles_distr;
    const m20 = evaluateSmBenchFunctional(20).muscles_distr;
    const m35 = evaluateSmBenchFunctional(35).muscles_distr;
    const m45 = evaluateSmBenchFunctional(45).muscles_distr;
    const m60 = evaluateSmBenchFunctional(60).muscles_distr;
    const m85 = evaluateSmBenchFunctional(85).muscles_distr;

    // Costal head: highest in decline, drops from flat -> 20°, absent by 30°+
    expect(mDec['Costal Head'].magnitude).toBeGreaterThan(mFlat['Costal Head'].magnitude);
    expect(mFlat['Costal Head'].magnitude).toBeGreaterThan(m20['Costal Head'].magnitude);
    expect(m35['Costal Head']).toBeUndefined();

    // Sternal head: monotonically decreases across 0° -> 20° -> 35° -> 45° -> 60°, absent overhead
    expect(mFlat['Sternal Head'].magnitude).toBeGreaterThan(m20['Sternal Head'].magnitude);
    expect(m20['Sternal Head'].magnitude).toBeGreaterThan(m35['Sternal Head'].magnitude);
    expect(m35['Sternal Head'].magnitude).toBeGreaterThan(m45['Sternal Head'].magnitude);
    expect(m45['Sternal Head'].magnitude).toBeGreaterThan(m60['Sternal Head'].magnitude);
    expect(m85['Sternal Head']).toBeUndefined();
    // Sternal lockout retraction at steep incline (Ackland 2008)
    expect(m60['Sternal Head'].x3).toBeLessThan(mFlat['Sternal Head'].x3);

    // Clavicular head: unimodal peak near 30–38° (Rodríguez-Ridao 2020; Trebs 2010), drops by 60° & 85°
    expect(m35['Clavicular Head'].magnitude).toBeGreaterThan(mFlat['Clavicular Head'].magnitude);
    expect(m35['Clavicular Head'].magnitude).toBeGreaterThan(m20['Clavicular Head'].magnitude);
    expect(m35['Clavicular Head'].magnitude).toBeGreaterThan(m60['Clavicular Head'].magnitude);
    expect(m60['Clavicular Head'].magnitude).toBeGreaterThan(m85['Clavicular Head'].magnitude);
    // Clavicular overhead lockout retraction (Ackland 2008)
    expect(m85['Clavicular Head'].x3).toBeLessThan(m35['Clavicular Head'].x3);

    // Anterior deltoid: monotonically increases from decline -> flat -> incline -> overhead
    expect(mDec['Anterior Deltoid'].magnitude).toBeLessThan(mFlat['Anterior Deltoid'].magnitude);
    expect(mFlat['Anterior Deltoid'].magnitude).toBeLessThan(m35['Anterior Deltoid'].magnitude);
    expect(m35['Anterior Deltoid'].magnitude).toBeLessThan(m60['Anterior Deltoid'].magnitude);
    expect(m60['Anterior Deltoid'].magnitude).toBeLessThan(m85['Anterior Deltoid'].magnitude);
    // Anterior deltoid late-ROM leverage increases with humeral elevation
    expect(m85['Anterior Deltoid'].y2).toBeGreaterThan(mFlat['Anterior Deltoid'].y2);

    // Lateral deltoid: absent on Smith rails <= 45°, recruited progressively > 45°
    expect(mFlat['Lateral Deltoid']).toBeUndefined();
    expect(m45['Lateral Deltoid']).toBeUndefined();
    expect(m60['Lateral Deltoid'].magnitude).toBeGreaterThan(0);
    expect(m85['Lateral Deltoid'].magnitude).toBeGreaterThan(m60['Lateral Deltoid'].magnitude);

    // Load coeff rises monotonically as absolute 1RM drops from decline -> flat -> overhead
    expect(evaluateSmBenchFunctional(-15).load_coeff).toBeLessThan(evaluateSmBenchFunctional(0).load_coeff);
    expect(evaluateSmBenchFunctional(0).load_coeff).toBeLessThan(evaluateSmBenchFunctional(30).load_coeff);
    expect(evaluateSmBenchFunctional(30).load_coeff).toBeLessThan(evaluateSmBenchFunctional(60).load_coeff);
    expect(evaluateSmBenchFunctional(60).load_coeff).toBeLessThan(evaluateSmBenchFunctional(85).load_coeff);
  });

  it('parses arbitrary integer angles, legacy SM Press / Italian aliases, and rejects non-SM exercises', () => {
    expect(parseSmBenchAngle('Flat SM Bench')).toBe(0);
    expect(parseSmBenchAngle('Flat SM Bench 2s')).toBe(0);
    expect(parseSmBenchAngle('0 SM Bench')).toBe(0);
    expect(parseSmBenchAngle('SM Piana')).toBe(0);
    expect(parseSmBenchAngle('Decline SM Bench')).toBe(-15);
    expect(parseSmBenchAngle('-15 SM Bench')).toBe(-15);
    expect(parseSmBenchAngle('SM Bench -10°')).toBe(-10);
    expect(parseSmBenchAngle('27 SM Bench | 3\' | 1-1-2-1')).toBe(27);
    expect(parseSmBenchAngle('SM Bench 33°')).toBe(33);
    expect(parseSmBenchAngle('30 SM Press | 2\'30" | 1-0-3-1')).toBe(30);
    expect(parseSmBenchAngle('Spinte mp 30° 3" eccentrica')).toBe(30);
    expect(parseSmBenchAngle('SM 15 ultime 2 forzato fermo in basso 1" 2s')).toBe(15);
    expect(parseSmBenchAngle('SM20')).toBe(20);
    expect(parseSmBenchAngle('75 SM Bench')).toBe(75);
    expect(parseSmBenchAngle('90 SM Bench')).toBe(90);

    // Non-SM exercises must not match
    expect(parseSmBenchAngle('Flat Barbell Bench')).toBeNull();
    expect(parseSmBenchAngle('32 DB Bench')).toBeNull();
    expect(parseSmBenchAngle('Bench 54 Pushdown')).toBeNull();
    expect(parseSmBenchAngle('Machine Shoulder Press')).toBeNull();
    expect(parseSmBenchAngle('Smith Squat 20')).toBeNull();
    expect(parseSmBenchAngle('Smith RDL 15')).toBeNull();

    // Full matchExercise integration
    const ex27 = matchExercise("27 SM Bench | 3'", defaultExercises);
    expect(ex27?.name).toBe('27 SM Bench');
    expect(ex27?.angle).toBe(27);
    expect(ex27?.load_multiplier).toBe(2);
    expect(ex27?.load_offset).toBe(20);

    const exPress30 = matchExercise("30 SM Press | 2'30\"", defaultExercises);
    expect(exPress30?.name).toBe('30 SM Bench');
    expect(exPress30?.angle).toBe(30);

    const exFlat = matchExercise('Flat SM Bench 2s', defaultExercises);
    expect(exFlat?.name).toBe('Flat SM Bench');
    expect(exFlat?.angle).toBe(0);
  });

  it('inherits base SM Bench overrides and initializes per-angle overrides with functional curves', () => {
    const baseOverrideLog = [
      'override: SM Bench | load_offset=15 | load_multiplier=1',
      '# 1',
      "27 SM Bench | 3' | 1-0-2-0",
      '80.. 10@9',
    ].join('\n');
    const parsedBase = parseLogbook(baseOverrideLog, defaultExercises);
    expect(parsedBase).toHaveLength(1);
    expect(parsedBase[0].exercise_obj.name).toBe('27 SM Bench');
    expect(parsedBase[0].exercise_obj.load_offset).toBe(15);
    expect(parsedBase[0].exercise_obj.load_multiplier).toBe(1);

    const angleOverrideLog = [
      'override: 27 SM Bench | fatigue=7.2',
      '# 1',
      "27 SM Bench | 3' | 1-0-2-0",
      '35.. 10@9',
    ].join('\n');
    const overDb = getExercisesWithOverrides(angleOverrideLog, defaultExercises);
    const over27 = overDb.find((e) => e.name === '27 SM Bench');
    expect(over27).toBeDefined();
    expect(over27.fatigue).toBe(7.2);
    expect(Object.keys(over27.muscles_distr).length).toBeGreaterThanOrEqual(5);
  });

  it('migrates legacy exercise DBs and expands SM Bench angles inside WorkoutSolver', () => {
    const legacyDb = [
      { ...defaultExercises[0] },
      buildSmBenchExercise(0, { load_multiplier: 1, load_offset: 12 }, 'Flat SM Bench'),
      buildSmBenchExercise(20, { load_multiplier: 1, load_offset: 12 }, '20 SM Bench'),
      buildSmBenchExercise(30, { load_multiplier: 1, load_offset: 12 }, '30 SM Press'),
      buildSmBenchExercise(42, { load_multiplier: 1, load_offset: 12 }, '42 SM Bench'),
    ].map((e) => {
      const copy = { ...e };
      delete copy.angle_model;
      delete copy.angle;
      return copy;
    });

    const migrated = migrateLegacySmBenchExercises(legacyDb);
    expect(migrated).toHaveLength(2);
    expect(migrated[1].name).toBe('SM Bench');
    expect(migrated[1].angle_model).toBe(SM_BENCH_ANGLE_MODEL);
    expect(migrated[1].load_multiplier).toBe(1);
    expect(migrated[1].load_offset).toBe(12);

    // No-op when already migrated
    expect(migrateLegacySmBenchExercises(migrated)).toBe(migrated);

    // Solver expands SM Bench into representative discrete angles
    const solver = new WorkoutSolver({ days: 1, calibration_steps: 0 }, defaultExercises);
    for (const ang of SM_BENCH_SOLVER_ANGLES) {
      expect(solver.db.some((e) => e.name === formatSmBenchName(ang))).toBe(true);
    }
    expect(solver.db.some((e) => e.name === 'SM Bench')).toBe(false);
  });
});
