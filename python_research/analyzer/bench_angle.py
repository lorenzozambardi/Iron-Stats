"""
Continuous Biomechanical Functional for Smith Machine Bench Press across
integer bench inclination angles theta in [-30°, 90°].

Grounded in electromyographic, hypertrophy, strength-ratio, and cadaveric
glenohumeral moment-arm literature:
- Rodríguez-Ridao et al. (2020), IJERPH: 0°, 15°, 30°, 45°, 60° EMG & 1RM
- Lauver, Cayot & Scheuermann (2016), EJSS: -15°, 0°, 30°, 45° phase-resolved EMG
- Trebs, Brandenburg & Pitney (2010), JSCR: 0°, 28°, 44°, 56° guided chest press EMG
- Coratella et al. (2020, 2022): -15°, 0°, 45° & overhead press excitation
- Barnett, Kippers & Turner (1995), JSCR: -18°, 0°, 40°, 90° pressing EMG
- Chaves et al. (2020), IJSM: horizontal vs incline upper-pectoral hypertrophy
- Schick et al. (2010), JSCR: Smith machine medial/lateral deltoid stabilization
- Lacerda et al. (2020): ROM peak timing (pec/delt ~24% vs triceps ~50%)
- Ackland et al. (2008) & Hik & Ackland (2019), J Anat: sub-regional moment arms

Strictly mirrors `frontend/src/benchAngleModel.js`.
"""

import math
import re
from typing import Any

SM_BENCH_ANGLE_MODEL = "sm_bench"
SM_BENCH_MIN_ANGLE = -30
SM_BENCH_MAX_ANGLE = 90
SM_BENCH_DEFAULT_ANGLE = 0
SM_BENCH_SOLVER_ANGLES: tuple[int, ...] = (-15, 0, 15, 30, 45, 60, 80)

LEGACY_SM_BENCH_NAMES = frozenset(
    {
        "flat sm bench",
        "20 sm bench",
        "30 sm press",
        "32 sm bench",
        "38 sm bench",
        "42 sm bench",
        "45 sm bench",
    }
)

_RE_NOISE_STRIP = re.compile(
    r"(?i)(?:\b\d+s\b|\b\d+'\d*\"|\b\d+\"|\b(?:ultime|mezze|reps?|fermo|giù|su|forzato|forzate|cheattate|dds|ds|macch|fullrom|cluster|set|bw|focus|contrazione|last|half|pause|down|up|cheated|machine|contraction)\b)"
)
_RE_NON_SM_EXCLUDE = re.compile(
    r"\b(?:barbell|bil|db|manubri|pushdown|triceps|tricipiti|flies|croci|curl|squat|rdl|deadlift|stacco|row|rematore|calf|polpacci|pressa|leg|pulldown|pulley|lat)\b",
    re.IGNORECASE,
)
_RE_ANGLE_BEFORE_SM = re.compile(
    r"(?:^|[^a-z0-9-])(-?\d{1,2})\s*°?\s*(?:(?:incline|inclinata|incl\.?|decline|declinata)\s+)?(?:sm\s*(?:(?:incline|inclinata|incl\.?|decline|declinata)\s+)?(?:bench|press)?|smith\s*(?:(?:incline|inclinata|incl\.?|decline|declinata)\s+)?(?:bench|press)?|mp\s*(?:bench|press)?)(?:$|[^a-z0-9])",
    re.IGNORECASE,
)
_RE_SM_BEFORE_ANGLE = re.compile(
    r"(?:^|[^a-z0-9])(?:(?:spinte|panca)\s+(?:mp|sm|smith)|(?:sm|smith)\s*(?:(?:incline|inclinata|incl\.?|decline|declinata)\s+)?(?:bench|press)?(?:\s+(?:incline|inclinata|incl\.?|decline|declinata))?)\s*(-?\d{1,2})\s*°?(?:$|[^a-z0-9])",
    re.IGNORECASE,
)
_RE_FLAT_SM = re.compile(
    r"(?:^|[^a-z0-9])(?:flat\s+(?:sm|smith)\s*(?:bench|press)?|(?:sm|smith)\s*(?:bench|press)?\s*(?:flat|piana)|panca\s+piana\s+(?:sm|smith|mp))(?:$|[^a-z0-9])",
    re.IGNORECASE,
)
_RE_DECLINE_SM = re.compile(
    r"(?:^|[^a-z0-9])(?:decline\s+(?:sm|smith)\s*(?:bench|press)?|(?:sm|smith)\s*(?:bench|press)?\s*(?:decline|declinata)|panca\s+declinata\s+(?:sm|smith|mp))(?:$|[^a-z0-9])",
    re.IGNORECASE,
)
_RE_BARE_SM = re.compile(r"^(?:sm|smith)\s*(?:bench|press)$", re.IGNORECASE)


def _clamp(value: float, lo: float, hi: float) -> float:
    return max(lo, min(hi, value))


def _smoothstep(edge0: float, edge1: float, x: float) -> float:
    if edge0 == edge1:
        return 1.0 if x >= edge1 else 0.0
    t = _clamp((x - edge0) / (edge1 - edge0), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def _round_half_up(value: float, decimals: int) -> float:
    factor = 10**decimals
    return math.floor(value * factor + 0.5 + 1e-12) / factor


def _js_round_int(value: float) -> int:
    """Matches JS Math.round(x) (half toward +inf)."""
    return math.floor(value + 0.5)


def normalize_bench_angle(
    raw_angle: float, fallback: int = SM_BENCH_DEFAULT_ANGLE
) -> int:
    try:
        num = float(raw_angle)
    except (TypeError, ValueError):
        return int(_clamp(float(fallback), SM_BENCH_MIN_ANGLE, SM_BENCH_MAX_ANGLE))
    if not math.isfinite(num):
        return int(_clamp(float(fallback), SM_BENCH_MIN_ANGLE, SM_BENCH_MAX_ANGLE))
    return int(_clamp(float(_js_round_int(num)), SM_BENCH_MIN_ANGLE, SM_BENCH_MAX_ANGLE))


def format_sm_bench_name(angle_deg: int) -> str:
    angle = normalize_bench_angle(angle_deg)
    return "Flat SM Bench" if angle == 0 else f"{angle} SM Bench"


def evaluate_sm_bench_functional(angle_deg: int) -> dict[str, Any]:
    """
    Evaluates the continuous Smith Machine Bench functional at an integer angle in [-30, 90].
    Returns dict with keys: angle, fatigue, load_coeff, muscles_distr.
    """
    angle = normalize_bench_angle(angle_deg)
    theta = float(angle)

    # 1. Unnormalized regional muscle recruitment weights w_m(theta)
    if theta >= 29.0:
        w_costal = 0.0
    elif theta <= 0.0:
        s_dec_exp = (1.0 - math.exp(theta / 18.0)) / (1.0 - math.exp(-30.0 / 18.0))
        w_costal = 0.130 + 0.145 * s_dec_exp
    else:
        u = theta / 29.0
        w_costal = 0.130 * ((1.0 - u) ** 0.90) * (1.0 + 0.15 * u)

    sternal_core = 0.470 / (1.0 + math.exp((theta - 34.0) / 13.0))
    sternal_decline = 1.0 - 0.16 * _smoothstep(0.0, -30.0, theta)
    sternal_gate = 1.0 - _smoothstep(64.0, 78.0, theta)
    w_sternal = sternal_core * sternal_decline * sternal_gate

    peak_clav = 35.0
    if theta <= peak_clav:
        w_clav = 0.068 + 0.296 * math.exp(-0.5 * (((theta - peak_clav) / 14.2) ** 2))
    else:
        w_clav = 0.062 + 0.302 * math.exp(-0.5 * (((theta - peak_clav) / 24.0) ** 2))
    w_clav *= 1.0 - 0.68 * _smoothstep(0.0, -30.0, theta)

    ad_dec_flat = 0.065 + 0.055 * _smoothstep(-30.0, 0.0, theta)
    ad_ramp = (0.390 / (1.0 + math.exp(-(theta - 47.5) / 11.2))) - (
        0.390 / (1.0 + math.exp(47.5 / 11.2))
    )
    w_ant_delt = max(0.05, ad_dec_flat + max(0.0, ad_ramp))

    w_lat_delt = 0.178 * (_smoothstep(45.0, 90.0, theta) ** 1.1)

    s_oh = _smoothstep(45.0, 85.0, theta)
    w_tri_lat = 0.090 + 0.010 * s_oh
    w_tri_med = 0.086 + 0.014 * s_oh
    w_tri_long = (
        0.040
        + 0.012 * _smoothstep(0.0, -30.0, theta)
        + 0.020 * _smoothstep(50.0, 85.0, theta)
    )

    raw_weights: list[tuple[str, float]] = [
        ("Costal Head", w_costal),
        ("Sternal Head", w_sternal),
        ("Clavicular Head", w_clav),
        ("Anterior Deltoid", w_ant_delt),
        ("Lateral Deltoid", w_lat_delt),
        ("Lateral Head", w_tri_lat),
        ("Medial Head", w_tri_med),
        ("Long Head", w_tri_long),
    ]

    active_entries = [(name, w) for name, w in raw_weights if w >= 0.005]
    total_weight = sum(w for _, w in active_entries)
    mags = {name: w / total_weight for name, w in active_entries}

    # 2. Continuous Bezier control-point functionals P_{0..3,m}(theta)
    s_dec = _smoothstep(0.0, -30.0, theta)
    s_inc_0_45 = _smoothstep(0.0, 45.0, theta)
    s_clav_opt = math.exp(-0.5 * (((theta - 34.0) / 18.0) ** 2))

    curves_by_name: dict[str, dict[str, float]] = {}

    if "Costal Head" in mags:
        s_c = _smoothstep(0.0, 25.0, theta)
        curves_by_name["Costal Head"] = {
            "x0": 0.0,
            "y0": _round_half_up(0.94 + 0.03 * s_dec - 0.03 * s_c, 3),
            "x1": _round_half_up(0.27 + 0.02 * s_dec - 0.02 * s_c, 3),
            "y1": _round_half_up(0.98 + 0.02 * s_dec - 0.04 * s_c, 3),
            "x2": _round_half_up(0.59 + 0.03 * s_dec - 0.02 * s_c, 3),
            "y2": _round_half_up(0.44 + 0.06 * s_dec - 0.05 * s_c, 3),
            "x3": _round_half_up(0.89 + 0.04 * s_dec - 0.02 * s_c, 3),
            "y3": 0.0,
            "magnitude": mags["Costal Head"],
        }

    if "Sternal Head" in mags:
        s_st_ret = _smoothstep(32.0, 75.0, theta)
        curves_by_name["Sternal Head"] = {
            "x0": 0.0,
            "y0": _round_half_up(0.90 + 0.02 * s_dec - 0.05 * s_inc_0_45 - 0.06 * s_st_ret, 3),
            "x1": _round_half_up(0.31 - 0.03 * s_inc_0_45 - 0.02 * s_st_ret, 3),
            "y1": _round_half_up(1.00 - 0.06 * s_inc_0_45 - 0.08 * s_st_ret, 3),
            "x2": _round_half_up(0.65 - 0.05 * s_inc_0_45 - 0.06 * s_st_ret, 3),
            "y2": _round_half_up(0.52 + 0.02 * s_dec - 0.08 * s_inc_0_45 - 0.10 * s_st_ret, 3),
            "x3": _round_half_up(1.00 - 0.22 * s_st_ret, 3),
            "y3": _round_half_up(
                max(
                    0.0,
                    0.16
                    * (1.0 - 0.19 * _smoothstep(0.0, 32.0, theta))
                    * (1.0 - _smoothstep(32.0, 46.0, theta)),
                ),
                3,
            ),
            "magnitude": mags["Sternal Head"],
        }

    if "Clavicular Head" in mags:
        s_cl_oh = _smoothstep(42.0, 85.0, theta)
        curves_by_name["Clavicular Head"] = {
            "x0": 0.0,
            "y0": _round_half_up(0.86 - 0.04 * s_dec + 0.05 * s_clav_opt + 0.10 * s_cl_oh, 3),
            "x1": _round_half_up(0.32 - 0.04 * s_cl_oh, 3),
            "y1": _round_half_up(
                min(1.0, 0.96 - 0.04 * s_dec + 0.04 * s_clav_opt - 0.08 * s_cl_oh), 3
            ),
            "x2": _round_half_up(0.66 - 0.10 * s_cl_oh, 3),
            "y2": _round_half_up(0.52 - 0.06 * s_dec + 0.05 * s_clav_opt - 0.16 * s_cl_oh, 3),
            "x3": _round_half_up(1.00 - 0.16 * s_cl_oh, 3),
            "y3": _round_half_up(
                max(
                    0.0,
                    (0.15 - 0.03 * s_dec + 0.03 * s_clav_opt)
                    * (1.0 - _smoothstep(42.0, 78.0, theta)),
                ),
                3,
            ),
            "magnitude": mags["Clavicular Head"],
        }

    if "Anterior Deltoid" in mags:
        s_ad_oh = _smoothstep(42.0, 85.0, theta)
        curves_by_name["Anterior Deltoid"] = {
            "x0": 0.0,
            "y0": _round_half_up(0.82 - 0.04 * s_dec + 0.06 * s_inc_0_45 - 0.02 * s_ad_oh, 3),
            "x1": _round_half_up(0.34 - 0.02 * s_ad_oh, 3),
            "y1": _round_half_up(
                min(1.0, 0.96 - 0.04 * s_dec + 0.04 * _smoothstep(0.0, 32.0, theta)), 3
            ),
            "x2": _round_half_up(0.67 - 0.01 * s_ad_oh, 3),
            "y2": _round_half_up(0.58 - 0.06 * s_dec + 0.06 * s_inc_0_45 + 0.06 * s_ad_oh, 3),
            "x3": 1.0,
            "y3": _round_half_up(0.20 - 0.04 * s_dec + 0.05 * s_inc_0_45 + 0.01 * s_ad_oh, 3),
            "magnitude": mags["Anterior Deltoid"],
        }

    if "Lateral Deltoid" in mags:
        s_ld = _smoothstep(45.0, 85.0, theta)
        curves_by_name["Lateral Deltoid"] = {
            "x0": 0.0,
            "y0": _round_half_up(0.54 + 0.06 * s_ld, 3),
            "x1": 0.36,
            "y1": 1.0,
            "x2": 0.68,
            "y2": _round_half_up(0.84 + 0.06 * s_ld, 3),
            "x3": 1.0,
            "y3": _round_half_up(0.36 + 0.06 * s_ld, 3),
            "magnitude": mags["Lateral Deltoid"],
        }

    if "Lateral Head" in mags:
        s_inc_20_45 = _smoothstep(20.0, 45.0, theta)
        curves_by_name["Lateral Head"] = {
            "x0": 0.0,
            "y0": _round_half_up(0.42 + 0.02 * s_dec - 0.06 * s_inc_0_45, 3),
            "x1": _round_half_up(0.37 - 0.01 * s_oh, 3),
            "y1": _round_half_up(0.78 - 0.02 * s_inc_20_45 + 0.02 * s_oh, 3),
            "x2": 0.72,
            "y2": 1.0,
            "x3": 1.0,
            "y3": _round_half_up(0.78 - 0.02 * s_inc_20_45, 3),
            "magnitude": mags["Lateral Head"],
        }

    if "Medial Head" in mags:
        curves_by_name["Medial Head"] = {
            "x0": 0.0,
            "y0": _round_half_up(0.45 + 0.02 * s_dec - 0.05 * s_inc_0_45, 3),
            "x1": _round_half_up(0.37 - 0.01 * s_oh, 3),
            "y1": _round_half_up(0.78 - 0.03 * s_inc_0_45 + 0.01 * s_oh, 3),
            "x2": 0.72,
            "y2": 0.98,
            "x3": 1.0,
            "y3": _round_half_up(0.82 - 0.02 * _smoothstep(30.0, 85.0, theta), 3),
            "magnitude": mags["Medial Head"],
        }

    if "Long Head" in mags:
        s_lh_oh = _smoothstep(45.0, 85.0, theta)
        curves_by_name["Long Head"] = {
            "x0": 0.0,
            "y0": _round_half_up(0.42 + 0.03 * s_dec - 0.06 * s_inc_0_45 + 0.08 * s_lh_oh, 3),
            "x1": _round_half_up(0.36 - 0.01 * s_lh_oh, 3),
            "y1": _round_half_up(0.76 + 0.02 * s_dec - 0.04 * s_inc_0_45 + 0.10 * s_lh_oh, 3),
            "x2": _round_half_up(0.70 - 0.02 * s_inc_0_45 + 0.02 * s_lh_oh, 3),
            "y2": _round_half_up(0.92 + 0.02 * s_dec - 0.04 * s_inc_0_45 + 0.08 * s_lh_oh, 3),
            "x3": 1.0,
            "y3": _round_half_up(0.62 + 0.03 * s_dec - 0.09 * s_inc_0_45 + 0.11 * s_lh_oh, 3),
            "magnitude": mags["Long Head"],
        }

    ordered_muscles = dict(
        sorted(curves_by_name.items(), key=lambda item: item[1]["magnitude"], reverse=True)
    )

    # 3. Systemic fatigue & load_coeff functionals
    fatigue = _round_half_up(
        6.6 + 0.15 * s_dec - 0.70 * (_smoothstep(0.0, 80.0, theta) ** 0.78),
        2,
    )
    load_coeff = _round_half_up(
        0.50 - 0.04 * s_dec + 0.20 * (_smoothstep(0.0, 85.0, theta) ** 0.75),
        3,
    )

    return {
        "angle": angle,
        "fatigue": fatigue,
        "load_coeff": load_coeff,
        "muscles_distr": ordered_muscles,
    }


def parse_sm_bench_angle(
    raw_name: str, default_angle: int = SM_BENCH_DEFAULT_ANGLE
) -> int | None:
    """
    Extracts an integer bench angle in [-30, 90] from any Smith Machine Bench / Press
    header or alias. Returns None if raw_name does not refer to an SM Bench exercise.
    """
    if not isinstance(raw_name, str):
        return None
    name_part = raw_name.split("|", 1)[0].strip()
    if not name_part:
        return None

    cleaned = re.sub(r"\s+", " ", _RE_NOISE_STRIP.sub("", name_part)).strip()
    if not cleaned:
        return None

    if _RE_NON_SM_EXCLUDE.search(cleaned):
        return None

    match = _RE_ANGLE_BEFORE_SM.search(cleaned)
    if match:
        return normalize_bench_angle(int(match.group(1)))

    match = _RE_SM_BEFORE_ANGLE.search(cleaned)
    if match:
        return normalize_bench_angle(int(match.group(1)))

    if _RE_FLAT_SM.search(cleaned):
        return 0

    if _RE_DECLINE_SM.search(cleaned):
        return -15

    if _RE_BARE_SM.match(cleaned):
        return normalize_bench_angle(default_angle)

    return None
