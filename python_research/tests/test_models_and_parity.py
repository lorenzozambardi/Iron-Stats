"""Unit and numerical-invariant tests for the Iron Stats Python engine."""

from __future__ import annotations

import numpy as np
import pytest

from analyzer.constants import (
    COEFF_PARTIAL,
    FATIGUE_BETA_ASS_LOC,
    FATIGUE_BETA_ASS_SYS,
    FATIGUE_BETA_PART_LOC,
    FATIGUE_BETA_PART_SYS,
    FATIGUE_ISO_BONUS,
    FATIGUE_LOC_SCALE,
    FATIGUE_MET_FLOOR,
    FATIGUE_REST_AMP,
    FATIGUE_REST_TAU,
    FATIGUE_RIR_DECAY,
    FATIGUE_SET_ACC,
    FATIGUE_STRETCH_WEIGHT,
    FATIGUE_SYS_EXP,
    FATIGUE_SYS_SCALE,
    FATIGUE_TUT_EXP,
    FATIGUE_TUT_REF,
    HARD_MAP,
)
from analyzer.metrics import (
    calculate_metrics,
    calculate_set_fatigue,
    calculate_set_fatigue_components,
    calculate_set_tuts,
    compute_effective_tut,
)
from analyzer.models import BezierProfile, Exercise, SetData, exercises_list
from analyzer.parser import analyze_workout_log, match_exercise, parse_rep_token
from analyzer.solver import (
    ScheduledExercise,
    ScheduledSet,
    SolverConfig,
    WorkoutSolver,
    WorkoutState,
    _set_systemic_fatigue,
    _set_tuts,
    calculate_rest,
    get_target_curve,
)


def test_default_exercises_monotone_and_normalized() -> None:
    assert len(exercises_list) > 0
    for ex in exercises_list:
        total_mag = sum(p.magnitude for p in ex.muscles_distr.values())
        assert total_mag == pytest.approx(1.0, abs=1e-3)
        for prof in ex.muscles_distr.values():
            assert prof.x0 < prof.x1 < prof.x2 < prof.x3
            assert min(prof.y0, prof.y1, prof.y2, prof.y3) >= 0.0


def test_bezier_rejects_non_monotone_x_and_negative_y() -> None:
    with pytest.raises(ValueError, match="Non-monotone or out-of-domain"):
        BezierProfile(0.4, 1.0, 0.33, 0.8, 0.66, 0.4, 0.6, 0.1, 0.2)
    with pytest.raises(ValueError, match="Non-monotone or out-of-domain"):
        BezierProfile(-0.1, 0.0, 0.3, 0.5, 0.6, 0.8, 1.0, 1.0, 0.5)
    with pytest.raises(ValueError, match="Negative Bezier y"):
        BezierProfile(0.1, 0.0, 0.3, -0.2, 0.6, 0.8, 0.9, 1.0, 0.5)


def test_bezier_option_a_and_gl3_conservation() -> None:
    prof = BezierProfile(0.2, 0.0, 0.33, 0.3, 0.66, 0.8, 0.9, 1.0, 0.9)
    t = np.linspace(0.0, 1.0, 50)
    x, _ = prof._eval_xy(t)
    # Option A standard cubic Bezier midpoint
    expected_mid = 0.125 * (0.2 + 3.0 * 0.33 + 3.0 * 0.66 + 0.9)
    x_mid, _ = prof._eval_xy(np.array([0.5]))
    assert float(x_mid[0]) == pytest.approx(expected_mid, abs=1e-12)

    curve = prof.get_curve(resolution=50)
    # 3-pt GL normalization matches parametric trapezoidal within O(h^2) (~6e-5)
    trap_area = float(np.sum(((curve[:-1] + curve[1:]) / 2.0) * np.diff(x)))
    assert trap_area == pytest.approx(prof.magnitude, rel=1e-4)
    # Exact 5-pt GL check on get_curve scale
    scale = prof.magnitude / prof.exact_area()
    pts, wts = np.polynomial.legendre.leggauss(5)
    tg = 0.5 * (pts + 1.0)
    wg = 0.5 * wts
    ug = 1.0 - tg
    yg = (ug**3) * prof.y0 + 3 * (ug**2) * tg * prof.y1 + 3 * ug * (tg**2) * prof.y2 + (tg**3) * prof.y3
    xpg = 3 * (ug**2) * (prof.x1 - prof.x0) + 6 * ug * tg * (prof.x2 - prof.x1) + 3 * (tg**2) * (prof.x3 - prof.x2)
    gl5_area = float(np.sum(wg * yg * xpg) * scale)
    assert gl5_area == pytest.approx(prof.magnitude, rel=1e-12)


def test_physical_curve_respects_support_and_uniform_grid() -> None:
    prof = BezierProfile(0.2, 0.0, 0.33, 0.3, 0.66, 0.8, 0.9, 1.0, 0.9)
    phys = prof.get_physical_curve(resolution=50)
    x_grid = np.linspace(0.0, 1.0, 50)
    assert np.all(phys[x_grid < 0.2] == 0.0)
    assert np.all(phys[x_grid > 0.9] == 0.0)
    assert phys[np.argmin(np.abs(x_grid - 0.5))] > 0.0
    # Riemann vs trapezoidal parity within 2e-2 on LR
    riemann_area = float(np.mean(phys))
    assert abs(riemann_area - prof.magnitude) < 0.05


def test_fatigue_continuous_at_zero_rep_rpe() -> None:
    # 15 reps at RPE 5 => early reps have RIR >= 10 and decay smoothly via exp(-k * RIR)
    tuts = calculate_set_tuts(15, 0, 0, 5.0, 1.0, 0.0, 2.0, 0.0)
    fat_sys, fat_loc = calculate_set_fatigue_components(15, 0, 0, 5.0, 1.0, 0.0, 2.0, 0.0, 1.0, 1.0, tuts=tuts)
    fat_rpe5 = calculate_set_fatigue(15, 0, 0, 5.0, 1.0, 0.0, 2.0, 0.0, 1.0, 1.0, tuts=tuts)
    j = np.arange(15)
    rir = (10.0 - 5.0) + (15 - 1 - j)
    g_rir = np.exp(-FATIGUE_RIR_DECAY * rir)
    tau_scale = (np.asarray(tuts) / FATIGUE_TUT_REF) ** FATIGUE_TUT_EXP
    expected_sys = FATIGUE_SYS_SCALE * ((1.0 / 5.0) ** FATIGUE_SYS_EXP) * float(np.sum(g_rir * tau_scale))
    expected_loc = (
        FATIGUE_LOC_SCALE
        * (1.0 + FATIGUE_STRETCH_WEIGHT * 0.3333)
        * float(np.sum((g_rir + FATIGUE_MET_FLOOR) * tau_scale))
    )
    assert fat_rpe5 == pytest.approx(expected_sys, rel=1e-9)
    assert fat_sys == pytest.approx(expected_sys, rel=1e-9)
    assert fat_loc == pytest.approx(expected_loc, rel=1e-9)


def test_solver_partial_weighting_and_dynamic_tut() -> None:
    cfg = SolverConfig()
    cfg.days = 1
    cfg.calibration_steps = 0
    solver = WorkoutSolver(cfg)

    lr = next(e for e in exercises_list if e.name == "LR")
    state_base = WorkoutState(1)
    ex_b = ScheduledExercise(lr)
    ex_b.sets = [ScheduledSet(10, 0, 9.0)]
    state_base.days[0] = [ex_b]

    state_part = WorkoutState(1)
    ex_p = ScheduledExercise(lr)
    ex_p.sets = [ScheduledSet(10, 10, 9.0)]
    state_part.days[0] = [ex_p]

    # Verify _set_tuts matches full metrics.py dynamic TUT and differs from E_vol
    tuts = calculate_set_tuts(10, 0, 10, 9.0, 1.0, 0.0, 2.0, 0.0)
    tot_t, eff_t = _set_tuts(10, 10, 9.0)
    assert tot_t == pytest.approx(float(np.sum(tuts)), abs=1e-12)
    assert eff_t == pytest.approx(compute_effective_tut(tuts, 10, 9.0), abs=1e-12)

    solver._return_raw = True
    _, raw_b = solver.evaluate_workout(state_base)
    _, raw_p = solver.evaluate_workout(state_part)
    solver._return_raw = False
    assert raw_b["tut"] != pytest.approx(raw_b["vol"], abs=1e-4)
    assert raw_p["tut"] != pytest.approx(raw_p["vol"], abs=1e-4)
    # Empty volume_dist should yield zero E_distr
    assert raw_b["distr"] == 0.0

    # Verify V_m partial contribution scales by COEFF_PARTIAL (0.33), matching sub_vols
    curve_lr = solver.ex_curves["LR"]["Lateral Deltoid"]
    vm_base = curve_lr * 10.0
    vm_part = curve_lr * 10.0 + curve_lr * (10.0 * COEFF_PARTIAL) * solver.partial_mask
    # On x > 0.3333, partial contribution is strictly zero; on x <= 0.3333 (and >= x0=0.2), ratio is 0.33
    mask_active = (solver.x_domain >= 0.2) & (solver.x_domain <= 0.3333)
    assert np.any(mask_active)
    ratio = (vm_part[mask_active] - vm_base[mask_active]) / vm_base[mask_active]
    assert np.allclose(ratio, COEFF_PARTIAL, atol=1e-12)


def test_solver_mutation_clamps_reps_and_rest_rounding() -> None:
    cfg = SolverConfig()
    cfg.days = 1
    cfg.min_reps = 12
    cfg.max_reps = 20
    cfg.min_ex = 1
    cfg.max_ex = 5
    cfg.calibration_steps = 0
    solver = WorkoutSolver(cfg)
    state = solver.generate_random_state()
    for _ in range(100):
        state = solver.mutate_workout(state)
        for ex in state.days[0]:
            for s in ex.sets:
                assert cfg.min_reps <= s.base_reps <= cfg.max_reps

    # Hack Squat & RDL fatigue=8.5 -> 3.25 mins -> rounds half-up to 3'30" matching JS
    assert calculate_rest(8.5) == "3'30\""


def test_partition_of_unity_exact_three_way_and_override() -> None:
    ex = Exercise(
        name="ThreeWay",
        muscles_distr={"Clavicular Head": 1.0, "Sternal Head": 1.0, "Costal Head": 1.0},
        fatigue=5.0,
        load_coeff=0.5,
    )
    assert sum(p.magnitude for p in ex.muscles_distr.values()) == pytest.approx(1.0, abs=1e-12)

    bad_log = (
        'override: ThreeWay | muscles_distr={"Clavicular Head":'
        '{"x0":0.5,"y0":1,"x1":0.3,"y1":1,"x2":0.6,"y2":1,"x3":1,"y3":1,"magnitude":1}}\n'
        "# 1\nThreeWay | 2' |\n50.. 10\n"
    )
    # Non-monotone override is rejected cleanly rather than stored unvalidated
    parsed_bad = analyze_workout_log(bad_log, [ex])
    assert len(parsed_bad) == 1
    assert set(parsed_bad[0].exercise_obj.muscles_distr.keys()) == {
        "Clavicular Head",
        "Sternal Head",
        "Costal Head",
    }


def test_rep_clamp_fractional_tut_and_fatigue_ordering() -> None:
    clamped = parse_rep_token("3(5)", [50.0])
    assert len(clamped) == 1
    assert clamped[0].base_reps == 0
    assert clamped[0].assisted_reps == 3

    log_8 = "# 1\nLR | 2' | 1-0-2-0\n10.. 10@8\n"
    log_85 = "# 1\nLR | 2' | 1-0-2-0\n10.. 10@8.5\n"
    log_9 = "# 1\nLR | 2' | 1-0-2-0\n10.. 10@9\n"
    m8 = calculate_metrics(analyze_workout_log(log_8, exercises_list))[0]
    m85 = calculate_metrics(analyze_workout_log(log_85, exercises_list))[0]
    m9 = calculate_metrics(analyze_workout_log(log_9, exercises_list))[0]
    assert m8["Eff TUT"] < m85["Eff TUT"] < m9["Eff TUT"]

    squat = next(e for e in exercises_list if e.name == "Barbell Squat")
    lr = next(e for e in exercises_list if e.name == "LR")
    f_squat = calculate_set_fatigue(10, 0, 0, 9.0, 1.0, 0.0, 2.0, 0.0, squat.fatigue, squat.load_coeff)
    f_lr = calculate_set_fatigue(10, 0, 0, 9.0, 1.0, 0.0, 2.0, 0.0, lr.fatigue, lr.load_coeff)
    assert f_squat > f_lr


def test_solver_macro_curve_expansion_and_partial_rpe_invariant() -> None:
    cfg = SolverConfig()
    cfg.days = 1
    cfg.calibration_steps = 0
    cfg.muscle_targets = {"Chest": "inv_sigmoid"}
    cfg.volume_dist = {"macros": {"Forearms": 100}, "subs": {"Forearms": {"Wrist Flexors": 100}}}
    solver = WorkoutSolver(cfg)

    assert "Sternal Head" in solver.T_m
    assert solver.T_m["Sternal Head"][0] > solver.T_m["Sternal Head"][-1]
    assert "Wrist Flexors" in solver.distr_muscles

    state = WorkoutState(1)
    lr = next(e for e in exercises_list if e.name == "LR")
    ex = ScheduledExercise(lr)
    ex.sets = [ScheduledSet(10, 4, 9.0)]
    state.days[0] = [ex]
    for _ in range(200):
        mut = solver.mutate_workout(state)
        for s in mut.days[0][0].sets:
            if s.rpe < 9.0:
                assert s.partial_reps == 0


def test_session_zero_filter_and_simplex_target_normalization() -> None:
    # Exercise before any `# 1` header has session == 0
    log = "LR | 2' | 1-0-2-0\n10.. 10@9\n# 1\nLR | 2' | 1-0-2-0\n10.. 8@9\n"
    parsed = analyze_workout_log(log, exercises_list)
    m_s0 = calculate_metrics(parsed, target_session=0)
    assert len(m_s0) == 1
    assert m_s0[0]["Session"] == 0
    assert m_s0[0]["Volume"] == pytest.approx(10.0)

    # Zero-sum non-empty muscles_distr must be rejected
    with pytest.raises(ValueError, match="positive"):
        Exercise(name="ZeroMag", muscles_distr={"Lateral Deltoid": 0.0}, fatigue=3.0, load_coeff=0.5)

    # Unnormalized volume_dist targets are normalized onto the simplex
    cfg = SolverConfig()
    cfg.days = 1
    cfg.calibration_steps = 0
    cfg.volume_dist = {
        "macros": {"Chest": 40, "Shoulders": 10},
        "subs": {"Chest": {"Sternal Head": 100}, "Shoulders": {"Lateral Deltoid": 100}},
    }
    solver = WorkoutSolver(cfg)
    assert sum(solver.target_sub_vol.values()) == pytest.approx(1.0, abs=1e-12)
    assert solver.target_sub_vol["Sternal Head"] == pytest.approx(0.8)
    assert solver.target_sub_vol["Lateral Deltoid"] == pytest.approx(0.2)


def test_bisection_small_dx_bounds_t_and_no_inplace_mutation() -> None:
    prof = BezierProfile(0.0, 0.0, 1e-6, 0.0, 2e-6, 1.0, 1.0, 1.0, 1.0)
    # Near x0 where x'(t) ~ 0, dual guard prevents premature y error
    y_val = prof.solve_y(1e-7)
    # Exact root satisfies x(t*) = 1e-7 -> t* ~ 0.0044260, y(t*) ~ 5.860326e-5
    assert abs(y_val - 5.86032566e-5) < 1e-6

    orig_a = BezierProfile(0.0, 0.0, 0.33, 0.5, 0.66, 0.8, 1.0, 1.0, 2.0)
    orig_b = BezierProfile(0.0, 0.0, 0.33, 0.5, 0.66, 0.8, 1.0, 1.0, 2.0)
    ex = Exercise(name="NoMut", muscles_distr={"Sternal Head": orig_a, "Clavicular Head": orig_b}, fatigue=5.0, load_coeff=0.5)
    assert orig_a.magnitude == 2.0
    assert ex.muscles_distr["Sternal Head"].magnitude == pytest.approx(0.5)

    with pytest.raises(ValueError, match="fatigue"):
        Exercise(name="NegFat", muscles_distr={"Sternal Head": 1.0}, fatigue=-1.0, load_coeff=0.5)
    with pytest.raises(ValueError, match="load_multiplier"):
        Exercise(name="ZeroMult", muscles_distr={"Sternal Head": 1.0}, fatigue=5.0, load_coeff=0.5, load_multiplier=0.0)


def test_extended_rep_fatigue_and_solver_surrogate_consistency() -> None:
    # Assisted & partial reps use decoupled v2 beyond-failure weights with sub-linear TUT scaling
    tuts = calculate_set_tuts(0, 2, 4, 10.0, 1.0, 0.0, 2.0, 0.0)
    fat_sys, fat_loc = calculate_set_fatigue_components(0, 2, 4, 10.0, 1.0, 0.0, 2.0, 0.0, 2.0, 1.0, tuts=tuts)
    fat = calculate_set_fatigue(0, 2, 4, 10.0, 1.0, 0.0, 2.0, 0.0, 2.0, 1.0, tuts=tuts)
    tau_ass = (3.0 / FATIGUE_TUT_REF) ** FATIGUE_TUT_EXP
    tau_part = (1.5 / FATIGUE_TUT_REF) ** FATIGUE_TUT_EXP
    expected_sys = (
        FATIGUE_SYS_SCALE
        * ((2.0 / 5.0) ** FATIGUE_SYS_EXP)
        * (2 * FATIGUE_BETA_ASS_SYS * tau_ass + 4 * FATIGUE_BETA_PART_SYS * tau_part)
    )
    expected_loc = (
        FATIGUE_LOC_SCALE
        * (1.0 + FATIGUE_STRETCH_WEIGHT * 0.3333)
        * (2 * FATIGUE_BETA_ASS_LOC * tau_ass + 4 * FATIGUE_BETA_PART_LOC * tau_part)
    )
    assert fat == pytest.approx(expected_sys, rel=1e-9)
    assert fat_sys == pytest.approx(expected_sys, rel=1e-9)
    assert fat_loc == pytest.approx(expected_loc, rel=1e-9)

    # Solver O(1) systemic fatigue surrogate matches closed-form geometric sum & scales with RPE
    s_rpe7 = _set_systemic_fatigue(10, 0, 7.0, 8.5, set_index=0, rest_seconds=210.0)
    s_rpe9 = _set_systemic_fatigue(10, 0, 9.0, 8.5, set_index=0, rest_seconds=210.0)
    s_rpe10_part = _set_systemic_fatigue(10, 4, 10.0, 8.5, set_index=1, rest_seconds=210.0)
    assert 0.0 < s_rpe7 < s_rpe9 < s_rpe10_part

    # Targeted omitted muscle incurs E_curve penalty rather than shrinking denominator
    cfg = SolverConfig()
    cfg.days = 1
    cfg.calibration_steps = 0
    cfg.volume_dist = {
        "macros": {"Chest": 50, "Shoulders": 50},
        "subs": {"Chest": {"Sternal Head": 100}, "Shoulders": {"Lateral Deltoid": 100}},
    }
    solver = WorkoutSolver(cfg)
    lr = next(e for e in exercises_list if e.name == "LR")
    st = WorkoutState(1)
    ex = ScheduledExercise(lr)
    ex.sets = [ScheduledSet(10, 0, 9.0)]
    st.days[0] = [ex]
    solver._return_raw = True
    _, raw = solver.evaluate_workout(st)
    solver._return_raw = False
    # Sternal Head has target > 0 but 0 volume -> must contribute mean(1^2)=1.0, averaged with LR Lateral Deltoid
    assert raw["curve"] > 0.5


def test_stretched_partial_magnitude_and_unrepresented_target_ecurve() -> None:
    # Exact GL3 stretched-ROM integral matches high-res physical-ROM integration
    hlr = next(e for e in exercises_list if e.name == "Hanging Leg Raises")
    abs_prof = hlr.muscles_distr["Abdominals"]
    p_mag = abs_prof.partial_magnitude(0.3333)
    assert 0.0 < p_mag < 0.02

    dl = next(e for e in exercises_list if e.name == "Deadlift")
    assert dl.muscles_distr["Erectors"].partial_magnitude(0.3333) == 0.0

    # Target muscle absent from DB (Wrist Flexors) must still be counted in E_curve's M_eval
    cfg = SolverConfig()
    cfg.days = 1
    cfg.calibration_steps = 0
    cfg.volume_dist = {
        "macros": {"Forearms": 50, "Shoulders": 50},
        "subs": {"Forearms": {"Wrist Flexors": 100}, "Shoulders": {"Lateral Deltoid": 100}},
    }
    solver = WorkoutSolver(cfg)
    lr = next(e for e in exercises_list if e.name == "LR")
    st = WorkoutState(1)
    ex = ScheduledExercise(lr)
    ex.sets = [ScheduledSet(10, 0, 9.0)]
    st.days[0] = [ex]
    solver._return_raw = True
    _, raw = solver.evaluate_workout(st)
    solver._return_raw = False
    # Wrist Flexors has target > 0 and 0 volume -> contributes mean(1^2) = 1.0 to M_eval
    assert raw["curve"] > 0.5

    # Macro-only volume_dist without subs falls back cleanly instead of disabling E_distr
    cfg_macro = SolverConfig()
    cfg_macro.days = 1
    cfg_macro.calibration_steps = 0
    cfg_macro.volume_dist = {"macros": {"Chest": 100}, "subs": {}}
    solver_macro = WorkoutSolver(cfg_macro)
    assert sum(solver_macro.target_sub_vol.values()) == pytest.approx(1.0, abs=1e-12)
    solver_macro._return_raw = True
    _, raw_m = solver_macro.evaluate_workout(st)
    solver_macro._return_raw = False
    expected_distr = 0.5 * (0.9**2 + 0.1**2 + sum(v**2 for v in solver_macro.target_sub_vol.values()))
    assert raw_m["distr"] == pytest.approx(expected_distr, abs=1e-12)


def test_rpe_clamping_hard_map_and_weighted_ecurve() -> None:
    # RPE > 10 is clamped to 10.0 across parser, SetData, and metrics; negative SetData raises
    parsed_high = parse_rep_token("10@12", [50.0])
    assert parsed_high[0].rpe == 10.0
    assert SetData(load=50.0, base_reps=10, rpe=12.0).rpe == 10.0
    assert calculate_set_fatigue(10, 0, 0, 12.0, 1.0, 0.0, 2.0, 0.0, 5.0) == pytest.approx(
        calculate_set_fatigue(10, 0, 0, 10.0, 1.0, 0.0, 2.0, 0.0, 5.0), rel=1e-12
    )
    with pytest.raises(ValueError, match="Negative RPE"):
        SetData(load=50.0, base_reps=10, rpe=-1.0)
    with pytest.raises(ValueError, match="Negative repetition"):
        SetData(load=50.0, base_reps=-1, rpe=9.0)

    # Case-insensitive "OLD" prefix works identically in Python
    old_parsed = analyze_workout_log("# 1\nLR | 2' | 1-0-2-0\nOLD 10, 8\n", exercises_list)
    assert len(old_parsed) == 1 and len(old_parsed[0].weeks[0].sets) == 2

    # Every HARD_MAP target exists in defaultExercises.json
    ex_names = {e.name for e in exercises_list}
    assert all(target in ex_names for target in HARD_MAP.values())
    m1 = match_exercise("Shoulder Press Machine", exercises_list)
    m2 = match_exercise("Incl Cable Pushdown", exercises_list)
    assert m1 is not None and m1.name == "Machine Shoulder Press"
    assert m2 is not None and m2.name == "Bench 54 Pushdown"

    # Peak-normalized logistic target curves & target-weighted E_curve invariance to untargeted synergists
    assert float(np.max(get_target_curve("sigmoid"))) == pytest.approx(1.0, abs=1e-12)
    assert float(np.max(get_target_curve("inv_sigmoid"))) == pytest.approx(1.0, abs=1e-12)

    cfg = SolverConfig()
    cfg.days = 1
    cfg.calibration_steps = 0
    cfg.volume_dist = {"macros": {"Shoulders": 100}, "subs": {"Shoulders": {"Lateral Deltoid": 100}}}
    solver = WorkoutSolver(cfg)
    assert solver.config.target_ratios["tut"] == 0.74
    lr = next(e for e in exercises_list if e.name == "LR")
    st = WorkoutState(1)
    ex = ScheduledExercise(lr)
    ex.sets = [ScheduledSet(10, 0, 9.0)]
    st.days[0] = [ex]
    solver._return_raw = True
    _, raw = solver.evaluate_workout(st)
    solver._return_raw = False
    # Untargeted Upper and Mid Trapezius (10% of LR) must not affect E_curve when Lateral Deltoid has 100% target
    curve_ld = solver.ex_curves["LR"]["Lateral Deltoid"]
    norm_ld = curve_ld / np.max(curve_ld)
    expected_mse = float(np.mean((norm_ld - 1.0) ** 2))
    assert raw["curve"] == pytest.approx(expected_mse, abs=1e-7)


def test_rest_clamp_narrow_grid_ecurve_and_single_ex_db() -> None:
    assert calculate_rest(15.0) == "3'30\""

    # Narrow profile between adjacent 50-pt grid nodes (1/49 ~ 0.0204) misses grid hits
    # yet E_curve in non-target mode must still weight active M_eval to sum 1.0
    ex_narrow = Exercise(
        name="NarrowEx",
        muscles_distr={
            "Lateral Deltoid": BezierProfile(0.501, 1.0, 0.503, 1.0, 0.506, 1.0, 0.509, 1.0, 0.5),
            "Sternal Head": BezierProfile(0.0, 1.0, 0.33, 1.0, 0.66, 1.0, 1.0, 1.0, 0.5),
        },
        fatigue=4.0,
        load_coeff=0.5,
    )
    import analyzer.solver as solver_mod
    orig_db = solver_mod.exercises_list
    try:
        solver_mod.exercises_list = [ex_narrow]
        cfg = SolverConfig()
        cfg.days = 1
        cfg.min_ex = 1
        cfg.max_ex = 1
        cfg.calibration_steps = 0
        cfg.muscle_targets = {"Sternal Head": "linear"}
        slv = WorkoutSolver(cfg)
        st = WorkoutState(1)
        se = ScheduledExercise(ex_narrow)
        se.sets = [ScheduledSet(10, 0, 9.0)]
        st.days[0] = [se]
        slv._return_raw = True
        _, raw = slv.evaluate_workout(st)
        slv._return_raw = False
        # Sternal Head is constant 1.0 vs linear (1-x); MSE = mean(x^2) over 50 pts ~ 0.340136
        expected_lin_mse = float(np.mean((1.0 - np.linspace(0.0, 1.0, 50)) ** 2))
        assert raw["curve"] == pytest.approx(expected_lin_mse, abs=1e-9)
        mutated = slv.mutate_workout(st)
        assert len(mutated.days[0]) == 1
    finally:
        solver_mod.exercises_list = orig_db


def test_per_macro_subs_normalization_and_unique_swap_guard() -> None:
    cfg = SolverConfig()
    cfg.days = 1
    cfg.calibration_steps = 0
    cfg.volume_dist = {
        "macros": {"Chest": 50, "Shoulders": 50},
        "subs": {"Chest": {"Sternal Head": 40, "Clavicular Head": 40}},
    }
    slv = WorkoutSolver(cfg)
    assert slv.target_sub_vol["Sternal Head"] == pytest.approx(0.25, abs=1e-12)
    assert slv.target_sub_vol["Clavicular Head"] == pytest.approx(0.25, abs=1e-12)
    shoulders_sum = sum(v for k, v in slv.target_sub_vol.items() if k not in ("Sternal Head", "Clavicular Head"))
    assert shoulders_sum == pytest.approx(0.50, abs=1e-12)

    # Two DB entries with identical name must not enable swap_ex
    import analyzer.solver as solver_mod
    orig_db = solver_mod.exercises_list
    dup_ex = Exercise(name="Dup", muscles_distr={"Lateral Deltoid": 1.0}, fatigue=3.0, load_coeff=0.5)
    try:
        solver_mod.exercises_list = [dup_ex, dup_ex]
        s_cfg = SolverConfig()
        s_cfg.days = 1
        s_cfg.min_ex = 1
        s_cfg.max_ex = 1
        s_cfg.calibration_steps = 0
        s_slv = WorkoutSolver(s_cfg)
        assert s_slv.unique_ex_count == 1
    finally:
        solver_mod.exercises_list = orig_db


def test_nan_rejection_old_prefix_boundary_and_calibrate_reset() -> None:
    nan = float("nan")
    with pytest.raises(ValueError, match="Non-finite"):
        BezierProfile(0.0, 0.0, 0.3, nan, 0.6, 1.0, 1.0, 1.0, 1.0)
    with pytest.raises(ValueError, match="Non-finite"):
        BezierProfile(0.0, 0.0, 0.3, 0.5, 0.6, 1.0, 1.0, 1.0, nan)
    with pytest.raises(ValueError, match="Non-finite"):
        Exercise(name="NaNEx", muscles_distr={"Lateral Deltoid": 1.0}, fatigue=nan, load_coeff=0.5)
    with pytest.raises(ValueError, match="Non-finite"):
        SetData(load=50.0, base_reps=10, rpe=nan)

    # Word boundary in RE_OLD_PREFIX must not strip "old " inside "bold 10"
    parsed = analyze_workout_log("# 1\nLR\nbold 10\n10.. 10\n", exercises_list)
    assert len(parsed) == 1 and len(parsed[0].weeks) == 1

    cfg = SolverConfig()
    cfg.days = 1
    cfg.calibration_steps = 5
    slv = WorkoutSolver(cfg)
    slv.calibrate()
    assert slv.scales
    slv.config.calibration_steps = 0
    slv.calibrate()
    assert slv.scales == {}


def test_exact_dyadic_root_override_finiteness_and_carry_forward() -> None:
    # Exact dyadic root t* = 0.5 must converge immediately without repelling
    sym_prof = BezierProfile(0.0, 0.0, 1.0 / 3.0, 1.0, 2.0 / 3.0, 1.0, 1.0, 0.0, 1.0)
    assert sym_prof.solve_y(0.5) == 0.75
    step_prof = BezierProfile(0.0, 0.0, 1.0 / 3.0, 0.0, 2.0 / 3.0, 1.0, 1.0, 1.0, 1.0)
    assert step_prof.solve_y(0.5) == 0.5
    assert step_prof.stretched_area(0.5) == pytest.approx(0.09375, abs=1e-15)

    # Non-finite or malformed overrides must be ignored without crashing or injecting inf/nan
    log_override = (
        "override: LR | load_offset=not_a_number | fatigue=inf | load_coeff=nan | load_multiplier=inf\n"
        "override: LR | muscles_distr=[1, 2]\n"
        "override: LR | muscles_distr={\"Lateral Deltoid\": \"bad\"}\n"
        "# 1\nLR\n10.. 10\nold 12..\n14..12..\n"
    )
    parsed = analyze_workout_log(log_override, exercises_list)
    assert len(parsed) == 1
    assert parsed[0].exercise_obj.load_offset == 0.0
    assert np.isfinite(parsed[0].exercise_obj.fatigue)
    assert len(parsed[0].weeks) == 3
    assert parsed[0].weeks[1].sets[0].load == 12.0
    assert parsed[0].weeks[2].sets[0].load == 14.0


def test_session_dates_blocks_parsing() -> None:
    log_with_dates = (
        "# 1\n"
        "Dates: \n"
        "05-01-2026\n"
        "12-01-2026\n"
        "\n"
        "LR | 2'\n"
        "10.. 10\n"
        "12.. 10\n"
        "\n"
        "# 2\n"
        "Dates:\n"
        "08-01-2026\n"
        "-\n"
        "22-01-2026\n"
        "\n"
        "LR | 2'\n"
        "10.. 10\n"
        "10.. 11\n"
        "12.. 10\n"
    )
    parsed = analyze_workout_log(log_with_dates, exercises_list)
    assert len(parsed) == 2
    assert [w.date for w in parsed[0].weeks] == ["2026-01-05", "2026-01-12"]
    assert [w.date for w in parsed[1].weeks] == ["2026-01-08", None, "2026-01-22"]


def test_word_boundary_matching_multiload_negative_dropsets_and_packaged_db() -> None:
    import importlib.resources
    from pathlib import Path

    from analyzer.parser import parse_line

    # Packaged defaultExercises.json must match frontend/src/defaultExercises.json
    pkg_json = importlib.resources.files("analyzer").joinpath("defaultExercises.json").read_text(encoding="utf-8")
    repo_json_path = Path(__file__).resolve().parents[2] / "frontend" / "src" / "defaultExercises.json"
    assert pkg_json == repo_json_path.read_text(encoding="utf-8")

    # Word-boundary HARD_MAP and clean_regex matching
    ex1 = match_exercise("Flat Barbell Bench 2s", exercises_list)
    ex2 = match_exercise("Flat SM Bench 2s", exercises_list)
    ex3 = match_exercise("Stiff Leg Deadlift 2s", exercises_list)
    assert ex1 is not None and ex1.name == "Flat Barbell Bench"
    assert ex2 is not None and ex2.name == "Flat SM Bench"
    assert ex3 is not None and ex3.name == "Stiff Leg Deadlift"

    # Multi-load sequential .. notation
    seq = parse_line("35.. 30.. 5, 7")
    assert [(s.load, s.base_reps) for s in seq] == [(35.0, 5), (30.0, 7)]

    # Negative dropset loads & multi-dropset carry-forward
    log = (
        "# 1\n"
        "Lat Machine | | 90\"\n"
        "-20/-30.. 10/8, 9/7\n"
        "-15/-25..\n"
        "10, old 8, 6\n"
    )
    parsed = analyze_workout_log(log, exercises_list)
    assert len(parsed) == 1
    assert parsed[0].rest_seconds == 90
    assert len(parsed[0].weeks) == 3
    assert [s.load for s in parsed[0].weeks[0].sets] == [-20.0, -30.0, -20.0, -30.0]
    assert [s.load for s in parsed[0].weeks[1].sets] == [-15.0, -25.0, -15.0, -25.0]
    assert [s.base_reps for s in parsed[0].weeks[2].sets] == [10, 8, 6]


def test_parser_inline_comments_frontmatter_and_solver_validation() -> None:
    log = (
        "---\n"
        "tags:\n"
        "  - bodybuilding\n"
        "---\n"
        "Focus: Intensity\n"
        "> Blockquote note\n\n"
        "# Push\n"
        "## Warmup\n"
        "Lat Machine | | 1.5-0.5-2.5-0.5\n"
        "05/01/2026\n"
        "90.. 10, 8+2 -- sporche\n"
        "95.., 85.. -- carry\n"
        "10, 8 -- no load\n"
    )
    parsed = analyze_workout_log(log, exercises_list)
    assert len(parsed) == 1
    assert parsed[0].session == 1
    assert (parsed[0].concentric, parsed[0].shortening_pause, parsed[0].eccentric, parsed[0].lengthening_pause) == (1.5, 0.5, 2.5, 0.5)
    assert len(parsed[0].weeks) == 3
    assert [s.load for s in parsed[0].weeks[1].sets] == [95.0, 85.0]
    assert [s.base_reps for s in parsed[0].weeks[1].sets] == [10, 8]
    assert [s.base_reps for s in parsed[0].weeks[2].sets] == [10, 8]

    # Boolean/blank Bezier coordinates in override JSON are rejected
    bad_over = analyze_workout_log(
        'override: LR | muscles_distr={"Lateral Deltoid": {"x0": true, "magnitude": 1.0}}\n# 1\nLR\n10.. 10\n',
        exercises_list,
    )
    assert bad_over[0].exercise_obj.muscles_distr["Lateral Deltoid"].x0 == 0.2

    # WorkoutSolver deduplicates DB by name and validates weights / target_ratios
    lr = next(e for e in exercises_list if e.name == "LR")
    cfg = SolverConfig()
    cfg.days = 1
    cfg.min_ex = 1
    cfg.max_ex = 1
    cfg.calibration_steps = 0
    dedup_solver = WorkoutSolver(cfg, db=[lr, lr])
    assert len(dedup_solver.db) == 1
    assert dedup_solver.unique_ex_count == 1

    bad_w_cfg = SolverConfig()
    bad_w_cfg.weights["curve"] = -1.0
    with pytest.raises(ValueError, match="Weight"):
        WorkoutSolver(bad_w_cfg)

    bad_r_cfg = SolverConfig()
    bad_r_cfg.target_ratios["vol"] = 1.5
    with pytest.raises(ValueError, match="Target ratio"):
        WorkoutSolver(bad_r_cfg)


def test_two_compartment_fatigue_v2_invariants() -> None:
    rdl = next(e for e in exercises_list if e.name == "RDL")
    tbar = next(e for e in exercises_list if e.name == "Machine T-Bar")
    flies = next(e for e in exercises_list if e.name == "DB Flies")
    assert tbar.fatigue == pytest.approx(5.4)

    # 1. Systemic hierarchy: heavy axial hinge (6 reps) > chest-supported machine row (11+3) > DB isolation (10)
    sys_rdl, loc_rdl = calculate_set_fatigue_components(
        6, 0, 0, 10.0, 1.0, 0.0, 2.0, 0.0, rdl.fatigue, stretch_fraction=rdl.stretch_fraction(), is_isolation=rdl.is_isolation
    )
    sys_tbar, loc_tbar = calculate_set_fatigue_components(
        11, 0, 3, 10.0, 1.0, 0.0, 2.0, 0.0, tbar.fatigue, stretch_fraction=tbar.stretch_fraction(), is_isolation=tbar.is_isolation
    )
    sys_flies, loc_flies = calculate_set_fatigue_components(
        10, 0, 0, 10.0, 1.0, 0.0, 2.0, 0.0, flies.fatigue, stretch_fraction=flies.stretch_fraction(), is_isolation=flies.is_isolation
    )
    assert sys_rdl > sys_tbar > sys_flies > 0.0
    assert loc_tbar > loc_rdl > 0.0
    assert loc_flies > 0.0

    # 2. Rest density & set accumulation: first set ignores rest; dropset continuation uses r_eff = 0
    s0_short, _ = calculate_set_fatigue_components(10, 0, 0, 9.0, 1.0, 0.0, 2.0, 0.0, 5.0, set_index=0, rest_seconds=30.0)
    s0_long, _ = calculate_set_fatigue_components(10, 0, 0, 9.0, 1.0, 0.0, 2.0, 0.0, 5.0, set_index=0, rest_seconds=240.0)
    assert s0_short == pytest.approx(s0_long, rel=1e-12)

    s1_drop, _ = calculate_set_fatigue_components(
        10, 0, 0, 9.0, 1.0, 0.0, 2.0, 0.0, 5.0, set_index=1, rest_seconds=180.0, is_dropset=True
    )
    s1_60, _ = calculate_set_fatigue_components(
        10, 0, 0, 9.0, 1.0, 0.0, 2.0, 0.0, 5.0, set_index=1, rest_seconds=60.0, is_dropset=False
    )
    s1_180, _ = calculate_set_fatigue_components(
        10, 0, 0, 9.0, 1.0, 0.0, 2.0, 0.0, 5.0, set_index=1, rest_seconds=180.0, is_dropset=False
    )
    assert s1_drop > s1_60 > s1_180 > s0_long
    expected_ratio_drop = (1.0 + FATIGUE_REST_AMP) * (1.0 + FATIGUE_SET_ACC)
    expected_ratio_60 = (1.0 + FATIGUE_REST_AMP * float(np.exp(-60.0 / FATIGUE_REST_TAU))) * (1.0 + FATIGUE_SET_ACC)
    assert s1_drop / s0_long == pytest.approx(expected_ratio_drop, rel=1e-12)
    assert s1_60 / s0_long == pytest.approx(expected_ratio_60, rel=1e-12)

    # 3. Stretch bias & isolation concentration elevate local fatigue without altering systemic fatigue
    sys_flat, loc_flat = calculate_set_fatigue_components(
        10, 0, 0, 9.0, 1.0, 0.0, 2.0, 0.0, 5.0, stretch_fraction=0.20, is_isolation=False
    )
    sys_stretch_iso, loc_stretch_iso = calculate_set_fatigue_components(
        10, 0, 0, 9.0, 1.0, 0.0, 2.0, 0.0, 5.0, stretch_fraction=0.60, is_isolation=True
    )
    assert sys_flat == pytest.approx(sys_stretch_iso, rel=1e-12)
    expected_loc_ratio = (
        (1.0 + FATIGUE_STRETCH_WEIGHT * 0.60) * (1.0 + FATIGUE_ISO_BONUS)
    ) / (1.0 + FATIGUE_STRETCH_WEIGHT * 0.20)
    assert loc_stretch_iso / loc_flat == pytest.approx(expected_loc_ratio, rel=1e-12)

    # 4. Parser dropset continuation + carry-forward + calculate_metrics Local Fatigue parity
    log = (
        "# 1\n"
        "Machine T-Bar | 2' | 1-0-2-0\n"
        "50/40.. 10/8@10\n"
        "55/45..\n"
    )
    parsed = analyze_workout_log(log, exercises_list)
    w1_sets = parsed[0].weeks[0].sets
    w2_sets = parsed[0].weeks[1].sets
    assert len(w1_sets) == 2 and len(w2_sets) == 2
    assert w1_sets[1].fatigue > 0.0 and w1_sets[1].local_fatigue > 0.0
    assert w2_sets[1].fatigue == pytest.approx(w1_sets[1].fatigue, rel=1e-12)
    assert w2_sets[1].local_fatigue == pytest.approx(w1_sets[1].local_fatigue, rel=1e-12)

    metrics = calculate_metrics(parsed, target_week=1)
    assert len(metrics) == 1
    assert metrics[0]["Fatigue"] == pytest.approx(w1_sets[0].fatigue + w1_sets[1].fatigue, rel=1e-9)
    assert metrics[0]["Local Fatigue"] == pytest.approx(w1_sets[0].local_fatigue + w1_sets[1].local_fatigue, rel=1e-9)

    # 5. Solver E_balance remains bounded in [0, 1] across multi-day workouts
    cfg = SolverConfig()
    cfg.days = 3
    cfg.calibration_steps = 0
    slv = WorkoutSolver(cfg)
    st = slv.generate_random_state()
    slv._return_raw = True
    _, raw = slv.evaluate_workout(st)
    slv._return_raw = False
    assert 0.0 <= raw["balance"] <= 1.0


def test_sm_bench_continuous_angle_functional_and_parser() -> None:
    from analyzer.bench_angle import (
        SM_BENCH_ANGLE_MODEL,
        SM_BENCH_MAX_ANGLE,
        SM_BENCH_MIN_ANGLE,
        SM_BENCH_SOLVER_ANGLES,
        evaluate_sm_bench_functional,
        format_sm_bench_name,
        parse_sm_bench_angle,
    )
    from analyzer.models import build_sm_bench_exercise

    # Consolidated default DB has one parametric SM Bench and no 30 SM Press
    sm_entries = [e for e in exercises_list if "sm " in f"{e.name.lower()} " or e.name.lower().startswith("sm ")]
    assert [e.name for e in sm_entries] == ["SM Bench"]
    assert sm_entries[0].angle_model == SM_BENCH_ANGLE_MODEL
    assert all(e.name != "30 SM Press" for e in exercises_list)

    # All 121 integer angles [-30..90] produce valid monotone Bezier profiles summing to 1.0
    for angle in range(SM_BENCH_MIN_ANGLE, SM_BENCH_MAX_ANGLE + 1):
        ex = build_sm_bench_exercise(angle)
        assert ex.angle == angle
        assert abs(sum(p.magnitude for p in ex.muscles_distr.values()) - 1.0) < 1e-12
        for prof in ex.muscles_distr.values():
            assert 0.0 <= prof.x0 < prof.x1 < prof.x2 < prof.x3 <= 1.0
            assert 0.0 <= min(prof.y0, prof.y1, prof.y2, prof.y3)
            assert max(prof.y0, prof.y1, prof.y2, prof.y3) <= 1.0
            assert prof.exact_area() > 0.05

    # Biomechanical trends across decline -> flat -> incline -> overhead
    m_dec = evaluate_sm_bench_functional(-15)["muscles_distr"]
    m_flat = evaluate_sm_bench_functional(0)["muscles_distr"]
    m_35 = evaluate_sm_bench_functional(35)["muscles_distr"]
    m_60 = evaluate_sm_bench_functional(60)["muscles_distr"]
    m_85 = evaluate_sm_bench_functional(85)["muscles_distr"]
    assert m_dec["Costal Head"]["magnitude"] > m_flat["Costal Head"]["magnitude"]
    assert "Costal Head" not in m_35
    assert m_flat["Sternal Head"]["magnitude"] > m_35["Sternal Head"]["magnitude"] > m_60["Sternal Head"]["magnitude"]
    assert "Sternal Head" not in m_85
    assert m_35["Clavicular Head"]["magnitude"] > m_flat["Clavicular Head"]["magnitude"]
    assert m_35["Clavicular Head"]["magnitude"] > m_60["Clavicular Head"]["magnitude"] > m_85["Clavicular Head"]["magnitude"]
    assert m_dec["Anterior Deltoid"]["magnitude"] < m_flat["Anterior Deltoid"]["magnitude"] < m_35["Anterior Deltoid"]["magnitude"] < m_60["Anterior Deltoid"]["magnitude"] < m_85["Anterior Deltoid"]["magnitude"]
    assert "Lateral Deltoid" not in m_flat
    assert m_85["Lateral Deltoid"]["magnitude"] > m_60["Lateral Deltoid"]["magnitude"] > 0.0

    # Parser angle resolution, legacy SM Press aliases, non-SM rejection, and override inheritance
    assert parse_sm_bench_angle("27 SM Bench | 3'") == 27
    assert parse_sm_bench_angle("-15 SM Bench") == -15
    assert parse_sm_bench_angle("30 SM Press | 2'30\"") == 30
    assert parse_sm_bench_angle("Spinte mp 30° 3\" eccentrica") == 30
    assert parse_sm_bench_angle("SM 15 ultime 2 forzato fermo in basso 1\" 2s") == 15
    assert parse_sm_bench_angle("Flat SM Bench 2s") == 0
    assert parse_sm_bench_angle("Smith Squat 20") is None
    assert parse_sm_bench_angle("Flat Barbell Bench") is None

    ex_27 = match_exercise("27 SM Bench | 3'", exercises_list)
    assert ex_27 is not None and ex_27.name == "27 SM Bench" and ex_27.angle == 27
    ex_30_press = match_exercise("30 SM Press | 2'30\"", exercises_list)
    assert ex_30_press is not None and ex_30_press.name == "30 SM Bench" and ex_30_press.angle == 30

    log = (
        "override: SM Bench | load_offset=15 | load_multiplier=1\n"
        "override: 27 SM Bench | fatigue=7.2\n"
        "# 1\n"
        "27 SM Bench | 3' | 1-0-2-0\n"
        "80.. 10@9\n"
        "35 SM Bench | 3' | 1-0-2-0\n"
        "75.. 10@9\n"
    )
    parsed = analyze_workout_log(log, exercises_list)
    assert len(parsed) == 2
    assert parsed[0].exercise_obj.name == "27 SM Bench"
    assert parsed[0].exercise_obj.fatigue == pytest.approx(7.2)
    assert parsed[0].exercise_obj.load_offset == pytest.approx(15.0)
    assert parsed[0].exercise_obj.load_multiplier == pytest.approx(1.0)
    assert parsed[1].exercise_obj.name == "35 SM Bench"
    assert parsed[1].exercise_obj.load_offset == pytest.approx(15.0)
    assert parsed[1].exercise_obj.load_multiplier == pytest.approx(1.0)

    # Solver expands SM Bench into discrete representative angles
    cfg = SolverConfig()
    cfg.days = 1
    cfg.calibration_steps = 0
    slv = WorkoutSolver(cfg)
    solver_names = {e.name for e in slv.db}
    for ang in SM_BENCH_SOLVER_ANGLES:
        assert format_sm_bench_name(ang) in solver_names
    assert "SM Bench" not in solver_names


def test_skipped_microcycles_dates_comments_and_extract_stats_parity() -> None:
    import importlib.util
    from pathlib import Path

    from analyzer.parser import (
        is_date_line,
        is_dates_block_line,
        is_skip_line,
        parse_date_token_to_iso,
    )

    assert is_skip_line("skip")
    assert is_skip_line("  SKIP -- chiusura Natale  ")
    assert not is_skip_line("skipping")
    assert not is_skip_line("skip 10")
    assert is_date_line("18-12-2026 -- vulken rubato")
    assert parse_date_token_to_iso("18-12-2026 -- vulken rubato") == "2026-12-18"
    assert is_dates_block_line("skip -- Natale")
    assert not is_date_line("-- standalone comment")

    log = (
        "# 1\n"
        "Dates:\n"
        "07-12-2026\n"
        "14-12-2026 -- nota sessione\n"
        "21-12-2026\n"
        "28-12-2026\n"
        "\n"
        "Lat Machine | 3' | 1-0-2-0\n"
        "100.. 10, 8\n"
        "100.. 11, 8\n"
        "100.. 11, 9\n"
        "105.. 10, 8\n"
        "\n"
        "# 2\n"
        "Dates:\n"
        "12-12-2026\n"
        "19-12-2026\n"
        "skip -- chiusura Natale\n"
        "02-01-2027\n"
        "\n"
        "RDL | 3' | 1-0-2-1\n"
        "160.. 6\n"
        "160.. 7\n"
        "165..\n"
        "\n"
        "Leg Curl | 2' | 1-0-2-1\n"
        "30.. 8, 7\n"
        "30.. 9, 7\n"
        "skip -- explicit duplicate skip\n"
        "30.. 10, 8\n"
    )

    parsed = analyze_workout_log(log, exercises_list)
    assert len(parsed) == 3

    # Session 1 keeps all 4 weeks with inline date comment parsed properly
    s1_lat = parsed[0]
    assert [w.week_num for w in s1_lat.weeks] == [1, 2, 3, 4]
    assert [w.date for w in s1_lat.weeks] == ["2026-12-07", "2026-12-14", "2026-12-21", "2026-12-28"]
    assert all(not w.skipped for w in s1_lat.weeks)

    # Session 2 RDL auto-inserts skipped m3 and carries forward m2 reps into m4 (165.. -> 7 reps)
    s2_rdl = parsed[1]
    assert [(w.week_num, w.skipped, w.date, len(w.sets)) for w in s2_rdl.weeks] == [
        (1, False, "2026-12-12", 1),
        (2, False, "2026-12-19", 1),
        (3, True, None, 0),
        (4, False, "2027-01-02", 1),
    ]
    assert s2_rdl.weeks[3].sets[0].load == pytest.approx(165.0)
    assert s2_rdl.weeks[3].sets[0].base_reps == 7

    # Session 2 Leg Curl with explicit `skip` at m3 consumes slot 3 once (no double skip)
    s2_lc = parsed[2]
    assert [(w.week_num, w.skipped, w.date, len(w.sets)) for w in s2_lc.weeks] == [
        (1, False, "2026-12-12", 2),
        (2, False, "2026-12-19", 2),
        (3, True, None, 0),
        (4, False, "2027-01-02", 2),
    ]

    # calculate_metrics emits no row for skipped session #2 in m3
    m_s2_w3 = calculate_metrics(parsed, target_session=2, target_week=3)
    assert m_s2_w3 == []
    m_s2_w4 = calculate_metrics(parsed, target_session=2, target_week=4)
    assert len(m_s2_w4) == 2

    # Trailing session skip in Dates: materializes trailing skipped WeekData
    trailing_log = (
        "# 1\n"
        "Dates:\n"
        "12-12-2026\n"
        "19-12-2026\n"
        "skip -- Natale\n"
        "\n"
        "RDL | 3' |\n"
        "160.. 6\n"
        "160.. 7\n"
    )
    trailing_parsed = analyze_workout_log(trailing_log, exercises_list)
    assert [(w.week_num, w.skipped, len(w.sets)) for w in trailing_parsed[0].weeks] == [
        (1, False, 1),
        (2, False, 1),
        (3, True, 0),
    ]

    # extract_stats.py parity: m3 excluded from full microcycles; session 2 skips m3 without fake 0 drop
    script_path = Path(__file__).resolve().parents[1] / "scripts" / "extract_stats.py"
    spec = importlib.util.spec_from_file_location("extract_stats_mod", script_path)
    assert spec is not None and spec.loader is not None
    extract_stats = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(extract_stats)

    sessions, all_weeks, full_weeks, fell_back = extract_stats.get_sessions_and_weeks(parsed, None, False)
    assert sessions == [1, 2]
    assert all_weeks == [1, 2, 3, 4]
    assert full_weeks == [1, 2, 4]
    assert fell_back is False
    assert extract_stats.get_skipped_sessions_by_week(parsed, None) == {3: [2]}

    _, s2_all, s2_full, _ = extract_stats.get_sessions_and_weeks(parsed, 2, False)
    assert s2_all == [1, 2, 4]
    assert s2_full == [1, 2, 4]

    comments = extract_stats.extract_inline_comments(log)
    assert (1, "Dates (W2)", "nota sessione") in comments
    assert (2, "skip (W3)", "chiusura Natale") in comments
    assert (2, "Leg Curl (W3, skip)", "explicit duplicate skip") in comments


def test_unilateral_flag_and_asymmetric_side_sets():
    from analyzer.metrics import calculate_metrics
    from analyzer.models import exercises_list
    from analyzer.parser import analyze_workout_log, match_exercise

    log_bi = "# 1\nLeg Extension | 2' | 1-0-2-1\n30.. 10\n"
    log_uni = "# 1\nLeg Extension | 2' | 1-0-2-1 | U\n30.. 10\n"
    log_lr = "# 1\nLeg Extension | 2' | 1-0-2-1 | U\n30.. 10L, 10R\n"
    log_asym = "# 1\nLeg Extension | 2' | 1-0-2-1 | U | partire dalla SX\n30.. 10, 10L\n"
    log_nat = "# 1\nSA Bayesian Curl | 2' | 1-0-2-0\n20.. 10\n"
    log_nat_dup = "# 1\nSA Bayesian Curl | 2' | 1-0-2-0 | U\n20.. 10\n"

    m_bi = calculate_metrics(analyze_workout_log(log_bi, exercises_list), target_week=1)[0]
    m_uni = calculate_metrics(analyze_workout_log(log_uni, exercises_list), target_week=1)[0]
    m_lr = calculate_metrics(analyze_workout_log(log_lr, exercises_list), target_week=1)[0]
    m_asym = calculate_metrics(analyze_workout_log(log_asym, exercises_list), target_week=1)[0]
    m_nat = calculate_metrics(analyze_workout_log(log_nat, exercises_list), target_week=1)[0]
    m_nat_dup = calculate_metrics(analyze_workout_log(log_nat_dup, exercises_list), target_week=1)[0]

    assert m_uni["sets"] == pytest.approx(m_bi["sets"], rel=1e-9)
    assert m_uni["volume"] == pytest.approx(m_bi["volume"], rel=1e-9)
    assert m_uni["effectiveReps"] == pytest.approx(m_bi["effectiveReps"], rel=1e-9)
    assert m_uni["localFatigue"] == pytest.approx(m_bi["localFatigue"], rel=1e-9)
    assert m_uni["tonnage"] == pytest.approx(m_bi["tonnage"] * 2.0, rel=1e-9)
    assert m_uni["effectiveTonnage"] == pytest.approx(m_bi["effectiveTonnage"] * 2.0, rel=1e-9)
    assert m_uni["totalTut"] == pytest.approx(m_bi["totalTut"] * 2.0, rel=1e-9)
    assert m_uni["effectiveTut"] == pytest.approx(m_bi["effectiveTut"] * 2.0, rel=1e-9)
    assert m_uni["fatigue"] == pytest.approx(m_bi["fatigue"] * 1.25, rel=1e-9)

    assert m_lr["sets"] == pytest.approx(1.0, rel=1e-9)
    assert m_lr["leftSets"] == pytest.approx(1.0, rel=1e-9)
    assert m_lr["rightSets"] == pytest.approx(1.0, rel=1e-9)
    assert m_lr["tonnage"] == pytest.approx(m_uni["tonnage"], rel=1e-9)
    assert m_lr["totalTut"] == pytest.approx(m_uni["totalTut"], rel=1e-9)

    assert m_asym["sets"] == pytest.approx(1.5, rel=1e-9)
    assert m_asym["leftSets"] == pytest.approx(2.0, rel=1e-9)
    assert m_asym["rightSets"] == pytest.approx(1.0, rel=1e-9)
    assert m_asym["tonnage"] == pytest.approx(m_bi["tonnage"] * 3.0, rel=1e-9)
    assert m_asym["totalTut"] == pytest.approx(m_bi["totalTut"] * 3.0, rel=1e-9)

    assert m_nat["tonnage"] == pytest.approx(m_nat_dup["tonnage"], rel=1e-9)
    assert m_nat["fatigue"] == pytest.approx(m_nat_dup["fatigue"], rel=1e-9)
    assert m_nat["totalTut"] == pytest.approx(m_nat_dup["totalTut"], rel=1e-9)

    fcp = next(e for e in exercises_list if e.name == "Flex Chest Press")
    assert fcp.load_multiplier == 2.0
    assert fcp.load_offset == 16.0
    pc = next(e for e in exercises_list if e.name == "Preacher Curl")
    assert pc.load_multiplier == 2.0
    assert pc.load_offset == 8.0
    assert next(e for e in exercises_list if e.name == "Cable Pronation").load_multiplier == 0.5
    assert next(e for e in exercises_list if e.name == "Rising").load_multiplier == 0.5
    assert next(e for e in exercises_list if e.name == "Cable Cupping").load_multiplier == 1.0
    assert match_exercise("rear delt cavo alto", exercises_list).name == "SA High Cable Rear Delt"
    assert match_exercise("high cable rear delt sa", exercises_list).name == "SA High Cable Rear Delt"
    assert match_exercise("bayesian", exercises_list).name == "SA Bayesian Curl"
    assert match_exercise("bayesian curl sa", exercises_list).name == "SA Bayesian Curl"








