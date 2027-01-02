
import math
from typing import Any

import numpy as np

from .constants import (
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
    MUSCLES,
    UNILATERAL_SYS_FATIGUE_MULT,
)
from .models import WorkoutExercise


def get_set_multipliers(is_unilateral: bool, side: str | None) -> tuple[float, float, float]:
    """Return ``(stim_mult, work_mult, sys_mult)`` for a single logged set.

    - Bilateral (not unilateral, ``side is None``): ``(1.0, 1.0, 1.0)``
    - Unilateral symmetric (``is_unilateral=True``, ``side is None``):
      ``(1.0, 2.0, 1.25)`` — 1 set of stimulus/local fatigue per limb, 2x total
      work (tonnage & TUT) across both limbs, and 1.25x systemic CNS fatigue.
    - Single-limb asymmetric set (``side in {'L', 'R'}``):
      ``(0.5, 1.0, 0.625)`` — exact conservation law ``10L + 10R == 10 (U)``.
    """
    if side in ("L", "R"):
        return 0.5, 1.0, UNILATERAL_SYS_FATIGUE_MULT * 0.5
    if is_unilateral:
        return 1.0, 2.0, UNILATERAL_SYS_FATIGUE_MULT
    return 1.0, 1.0, 1.0


def calculate_set_tuts(
    base_reps: int,
    assisted_reps: int,
    partial_reps: int,
    rpe: float,
    concentric: float,
    shortening_pause: float,
    eccentric: float,
    lengthening_pause: float,
) -> list[float] | np.ndarray:
    """
    Calculates the Time Under Tension (TUT) for each rep in a set.
    
    The TUT for a standard rep is the sum of concentric, pauses, and eccentric phases.
    As the set approaches failure (measured by RIR = Reps In Reserve), reps become
    progressively slower. We apply a 'slowdown' modifier to the concentric phase based on the RIR:
    - RIR < 1.0 (grind): +1.60 seconds
    - 1.0 <= RIR < 2.0: +1.00 seconds
    - 2.0 <= RIR < 3.0: +0.60 seconds
    - 3.0 <= RIR < 4.0: +0.35 seconds
    - 4.0 <= RIR < 5.0: +0.15 seconds
    - RIR >= 5.0: +0.00 seconds
    
    Partial reps are assumed to take half the normal TUT.
    """
    if (base_reps + assisted_reps + partial_reps) == 0:
        return np.array([])

    rpe = min(10.0, max(0.0, float(rpe)))
    base_tuts = np.array([])
    if base_reps > 0:
        j = np.arange(base_reps)
        rir = (10.0 - rpe) + (base_reps - 1 - j)
        slowdown = np.zeros(base_reps)
        slowdown[rir < 1.0] = 1.60
        slowdown[(rir >= 1.0) & (rir < 2.0)] = 1.00
        slowdown[(rir >= 2.0) & (rir < 3.0)] = 0.60
        slowdown[(rir >= 3.0) & (rir < 4.0)] = 0.35
        slowdown[(rir >= 4.0) & (rir < 5.0)] = 0.15
        base_tuts = concentric + slowdown + shortening_pause + eccentric + lengthening_pause

    base_rep_tut = concentric + shortening_pause + eccentric + lengthening_pause
    ass_tuts = np.full(assisted_reps, base_rep_tut) if assisted_reps > 0 else np.array([])
    part_tuts = np.full(partial_reps, 0.5 * base_rep_tut) if partial_reps > 0 else np.array([])

    return np.concatenate([base_tuts, ass_tuts, part_tuts])


def compute_effective_tut(
    tuts: list[float] | np.ndarray,
    base_reps: int,
    rpe: float,
) -> float:
    """Compute effective TUT continuously over fractional effective base reps plus extended reps."""
    if len(tuts) == 0:
        return 0.0
    rpe_clamped = min(10.0, max(0.0, float(rpe)))
    eff_base = min(float(base_reps), max(0.0, rpe_clamped - 4.0))
    full_eff = int(eff_base)
    frac = eff_base - full_eff
    start_idx = max(0, base_reps - full_eff)
    bounded_end = min(base_reps, len(tuts))
    bounded_start = min(start_idx, bounded_end)
    base_tut = float(sum(tuts[bounded_start:bounded_end]))
    if frac > 0.0 and start_idx > 0 and start_idx - 1 < len(tuts):
        base_tut += frac * float(tuts[start_idx - 1])
    extended_tut = float(sum(tuts[bounded_end:]))
    return base_tut + extended_tut


def calculate_set_fatigue_components(
    base_reps: int,
    assisted_reps: int,
    partial_reps: int,
    rpe: float,
    concentric: float,
    shortening_pause: float,
    eccentric: float,
    lengthening_pause: float,
    fatigue: float,
    load_coeff: float = 1.0,
    tuts: list[float] | np.ndarray | None = None,
    set_index: int = 0,
    rest_seconds: float = 120.0,
    is_dropset: bool = False,
    stretch_fraction: float = 0.3333,
    is_isolation: bool = False,
) -> tuple[float, float]:
    """
    Two-compartment neuromuscular fatigue model returning (systemic_fatigue, local_fatigue).

    - Systemic (CNS / axial) fatigue uses a convex RIR effort kernel ``exp(-k * RIR)``,
      sub-linear TUT scaling ``(tau / tau_ref)^gamma``, convex systemic exercise scaling
      ``(F_ex / 5)^p``, and decoupled beyond-failure weights (higher cost for forced/assisted
      reps, lower systemic cost for lengthened partials), modulated by rest density and
      intra-exercise set accumulation.
    - Local (peripheral / tissue) fatigue adds a per-rep metabolic floor, higher lengthened-partial
      weighting, stretched-ROM mechanical strain from the exercise's Bezier profile, and
      single-joint local concentration. (`load_coeff` is retained for API compatibility.)
    """
    _ = load_coeff
    rpe_clamped = min(10.0, max(0.0, float(rpe)))
    actual_tuts = (
        np.asarray(tuts, dtype=float)
        if tuts is not None and len(tuts) > 0
        else np.asarray(
            calculate_set_tuts(
                base_reps,
                assisted_reps,
                partial_reps,
                rpe_clamped,
                concentric,
                shortening_pause,
                eccentric,
                lengthening_pause,
            ),
            dtype=float,
        )
    )

    eff_sys = 0.0
    eff_loc = 0.0

    if base_reps > 0 and len(actual_tuts) > 0:
        n_base = min(base_reps, len(actual_tuts))
        j = np.arange(n_base, dtype=float)
        rir = (10.0 - rpe_clamped) + (base_reps - 1 - j)
        g_rir = np.exp(-FATIGUE_RIR_DECAY * rir)
        tau_scale = np.power(np.maximum(0.0, actual_tuts[:n_base]) / FATIGUE_TUT_REF, FATIGUE_TUT_EXP)
        eff_sys += float(np.sum(g_rir * tau_scale))
        eff_loc += float(np.sum((g_rir + FATIGUE_MET_FLOOR) * tau_scale))

    if assisted_reps > 0 and len(actual_tuts) > base_reps:
        n_ass = min(assisted_reps, len(actual_tuts) - base_reps)
        tau_scale_ass = np.power(
            np.maximum(0.0, actual_tuts[base_reps : base_reps + n_ass]) / FATIGUE_TUT_REF,
            FATIGUE_TUT_EXP,
        )
        sum_ass = float(np.sum(tau_scale_ass))
        eff_sys += FATIGUE_BETA_ASS_SYS * sum_ass
        eff_loc += FATIGUE_BETA_ASS_LOC * sum_ass

    if partial_reps > 0 and len(actual_tuts) > base_reps + assisted_reps:
        start_idx = base_reps + assisted_reps
        n_part = min(partial_reps, len(actual_tuts) - start_idx)
        tau_scale_part = np.power(
            np.maximum(0.0, actual_tuts[start_idx : start_idx + n_part]) / FATIGUE_TUT_REF,
            FATIGUE_TUT_EXP,
        )
        sum_part = float(np.sum(tau_scale_part))
        eff_sys += FATIGUE_BETA_PART_SYS * sum_part
        eff_loc += FATIGUE_BETA_PART_LOC * sum_part

    idx = max(0, int(set_index))
    r_eff = 0.0 if is_dropset else max(0.0, float(rest_seconds))
    rho_rest = (
        1.0 + FATIGUE_REST_AMP * math.exp(-r_eff / FATIGUE_REST_TAU)
        if (idx > 0 or is_dropset)
        else 1.0
    )
    set_acc = 1.0 + FATIGUE_SET_ACC * idx

    s_sys = (max(0.0, float(fatigue)) / 5.0) ** FATIGUE_SYS_EXP
    sf = min(1.0, max(0.0, float(stretch_fraction)))
    s_loc = (1.0 + FATIGUE_STRETCH_WEIGHT * sf) * (1.0 + FATIGUE_ISO_BONUS if is_isolation else 1.0)

    systemic = FATIGUE_SYS_SCALE * s_sys * eff_sys * rho_rest * set_acc
    local = FATIGUE_LOC_SCALE * s_loc * eff_loc * rho_rest * set_acc
    return float(systemic), float(local)


def calculate_set_fatigue(
    base_reps: int,
    assisted_reps: int,
    partial_reps: int,
    rpe: float,
    concentric: float,
    shortening_pause: float,
    eccentric: float,
    lengthening_pause: float,
    fatigue: float,
    load_coeff: float = 1.0,
    tuts: list[float] | np.ndarray | None = None,
    set_index: int = 0,
    rest_seconds: float = 120.0,
    is_dropset: bool = False,
    stretch_fraction: float = 0.3333,
    is_isolation: bool = False,
) -> float:
    """Return systemic (CNS / axial) fatigue for a set."""
    systemic, _ = calculate_set_fatigue_components(
        base_reps=base_reps,
        assisted_reps=assisted_reps,
        partial_reps=partial_reps,
        rpe=rpe,
        concentric=concentric,
        shortening_pause=shortening_pause,
        eccentric=eccentric,
        lengthening_pause=lengthening_pause,
        fatigue=fatigue,
        load_coeff=load_coeff,
        tuts=tuts,
        set_index=set_index,
        rest_seconds=rest_seconds,
        is_dropset=is_dropset,
        stretch_fraction=stretch_fraction,
        is_isolation=is_isolation,
    )
    return systemic


def calculate_metrics(
    workout_data: list[WorkoutExercise],
    target_session: int | None = None,
    target_week: int | None = None,
    target_macro: str | None = None,
    target_sub: str | None = None,
):
    """
    Aggregates metrics (Volume, Tonnage, Fatigue, TUT) across the parsed workout log.
    
    Can optionally filter by session, week, macro muscle group (e.g., 'Chest'), or 
    sub-muscle (e.g., 'Upper Chest'). Metrics are multiplied by the distribution 
    coefficient (Area Under Curve of the muscle profile) for accurate proportioning.
    """
    results = []
    for w_ex in workout_data:
        if target_session is not None and w_ex.session != target_session:
            continue
        ex = w_ex.exercise_obj
        if target_macro and target_macro not in {
            MUSCLES.get(sub) for sub in ex.muscles_distr
        }:
            continue
        if target_sub and target_sub not in ex.muscles_distr:
            continue
        
        def get_magnitude(val: Any) -> float:
            if isinstance(val, (int, float)):
                return float(val)
            if hasattr(val, "magnitude"):
                return float(val.magnitude)
            if isinstance(val, dict) and "magnitude" in val:
                return float(val["magnitude"])
            return 0.0

        if target_sub:
            distr_sum = get_magnitude(ex.muscles_distr.get(target_sub, 0.0))
        elif target_macro:
            distr_sum = sum(
                get_magnitude(val)
                for m, val in ex.muscles_distr.items()
                if MUSCLES.get(m) == target_macro
            )
        else:
            distr_sum = 1.0

        for w_data in w_ex.weeks:
            if target_week is not None and w_data.week_num != target_week:
                continue
            
            if w_data.skipped or not w_data.sets:
                continue

            is_unilat = bool(getattr(w_ex, "is_unilateral", False) or getattr(ex, "is_unilateral", False))
            mults = [get_set_multipliers(is_unilat, getattr(s, "side", None)) for s in w_data.sets]
            stim_arr = np.array([m[0] for m in mults], dtype=float)
            work_arr = np.array([m[1] for m in mults], dtype=float)
            sys_arr = np.array([m[2] for m in mults], dtype=float)

            raw_tot_reps_arr = np.array([s.total_reps for s in w_data.sets], dtype=float)
            raw_eff_reps_arr = np.array([s.effective_reps for s in w_data.sets], dtype=float)
            actual_load_arr = np.array([(s.load * ex.load_multiplier) + ex.load_offset for s in w_data.sets], dtype=float)

            vol = float(np.sum(raw_tot_reps_arr * stim_arr * distr_sum))

            if vol > 0:
                ton = float(np.sum(actual_load_arr * raw_tot_reps_arr * work_arr * distr_sum))
                eff_ton = float(np.sum(actual_load_arr * raw_eff_reps_arr * work_arr * distr_sum))
                weighted_ton = ton * ex.load_coeff
                eff_weighted_ton = eff_ton * ex.load_coeff
                eff_reps = float(np.sum(raw_eff_reps_arr * stim_arr * distr_sum))

                ex_stretch = ex.stretch_fraction()
                total_fat = 0.0
                total_loc_fat = 0.0
                prev_ds_id: str | None = None
                for set_idx, s in enumerate(w_data.sets):
                    is_ds_cont = bool(s.dropset_id and s.dropset_id == prev_ds_id)
                    if s.fatigue > 0.0 and s.local_fatigue > 0.0:
                        set_sys, set_loc = s.fatigue, s.local_fatigue
                    else:
                        comp_sys, comp_loc = calculate_set_fatigue_components(
                            base_reps=s.base_reps,
                            assisted_reps=s.assisted_reps,
                            partial_reps=s.partial_reps,
                            rpe=s.rpe,
                            concentric=w_ex.concentric,
                            shortening_pause=w_ex.shortening_pause,
                            eccentric=w_ex.eccentric,
                            lengthening_pause=w_ex.lengthening_pause,
                            fatigue=ex.fatigue,
                            load_coeff=ex.load_coeff,
                            tuts=s.tuts,
                            set_index=set_idx,
                            rest_seconds=float(w_ex.rest_seconds),
                            is_dropset=is_ds_cont,
                            stretch_fraction=ex_stretch,
                            is_isolation=ex.is_isolation,
                        )
                        set_sys = s.fatigue if s.fatigue > 0.0 else comp_sys
                        set_loc = s.local_fatigue if s.local_fatigue > 0.0 else comp_loc
                    total_fat += set_sys * float(sys_arr[set_idx])
                    total_loc_fat += set_loc * float(stim_arr[set_idx])
                    prev_ds_id = s.dropset_id
                total_fat *= distr_sum
                total_loc_fat *= distr_sum

                total_tut = 0.0
                effective_tut = 0.0
                left_sets = 0.0
                right_sets = 0.0
                for set_idx, s in enumerate(w_data.sets):
                    w_mult = float(work_arr[set_idx])
                    s_side = getattr(s, "side", None)
                    if s_side == "L":
                        left_sets += 1.0
                    elif s_side == "R":
                        right_sets += 1.0
                    else:
                        left_sets += 1.0
                        right_sets += 1.0
                    if s.total_tut > 0.0:
                        total_tut += s.total_tut * w_mult
                        effective_tut += s.effective_tut * w_mult
                    elif (s.base_reps + s.assisted_reps + s.partial_reps) > 0:
                        tuts = (
                            s.tuts
                            if s.tuts is not None and len(s.tuts) > 0
                            else calculate_set_tuts(
                                base_reps=s.base_reps,
                                assisted_reps=s.assisted_reps,
                                partial_reps=s.partial_reps,
                                rpe=s.rpe,
                                concentric=w_ex.concentric,
                                shortening_pause=w_ex.shortening_pause,
                                eccentric=w_ex.eccentric,
                                lengthening_pause=w_ex.lengthening_pause,
                            )
                        )
                        total_tut += float(sum(tuts)) * w_mult
                        effective_tut += compute_effective_tut(tuts, s.base_reps, s.rpe) * w_mult
                total_tut *= distr_sum
                effective_tut *= distr_sum
                sets_count = float(np.sum(stim_arr)) * distr_sum
                left_sets *= distr_sum
                right_sets *= distr_sum

                results.append(
                    {
                        "Session": w_ex.session,
                        "Name": ex.name,
                        "Week": w_data.week_num,
                        "Volume": vol,
                        "Tonnage": ton,
                        "Eff Tonnage": eff_ton,
                        "Weighted Tonnage": weighted_ton,
                        "Eff Weighted Tonnage": eff_weighted_ton,
                        "Fatigue": total_fat,
                        "Local Fatigue": total_loc_fat,
                        "Eff Reps": eff_reps,
                        "TUT": total_tut,
                        "Eff TUT": effective_tut,
                        "Sets": sets_count,
                        "Left Sets": left_sets,
                        "Right Sets": right_sets,
                        "session": w_ex.session,
                        "name": ex.name,
                        "week": w_data.week_num,
                        "volume": vol,
                        "tonnage": ton,
                        "effectiveTonnage": eff_ton,
                        "weightedTonnage": weighted_ton,
                        "effectiveWeightedTonnage": eff_weighted_ton,
                        "fatigue": total_fat,
                        "localFatigue": total_loc_fat,
                        "effectiveReps": eff_reps,
                        "totalTut": total_tut,
                        "effectiveTut": effective_tut,
                        "sets": sets_count,
                        "leftSets": left_sets,
                        "rightSets": right_sets,
                    }
                )
    return results
