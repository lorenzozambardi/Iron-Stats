import math
from dataclasses import dataclass, field
from typing import Any

import numpy as np

# 3-point Gauss-Legendre nodes and weights mapped to [0, 1] (exact up to degree 5).
_GL3_HALF_STEP = math.sqrt(3.0 / 5.0) * 0.5
_GL3_T = (0.5 - _GL3_HALF_STEP, 0.5, 0.5 + _GL3_HALF_STEP)
_GL3_W = (5.0 / 18.0, 8.0 / 18.0, 5.0 / 18.0)

try:
    from .bench_angle import (
        LEGACY_SM_BENCH_NAMES,
        SM_BENCH_ANGLE_MODEL,
        SM_BENCH_DEFAULT_ANGLE,
        SM_BENCH_MAX_ANGLE,
        SM_BENCH_MIN_ANGLE,
        SM_BENCH_SOLVER_ANGLES,
        evaluate_sm_bench_functional,
        format_sm_bench_name,
        normalize_bench_angle,
    )
    from .constants import COEFF_ASSISTED, COEFF_PARTIAL
except ImportError:
    import sys
    from pathlib import Path
    sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
    from analyzer.bench_angle import (
        LEGACY_SM_BENCH_NAMES,
        SM_BENCH_ANGLE_MODEL,
        SM_BENCH_DEFAULT_ANGLE,
        SM_BENCH_MAX_ANGLE,
        SM_BENCH_MIN_ANGLE,
        SM_BENCH_SOLVER_ANGLES,
        evaluate_sm_bench_functional,
        format_sm_bench_name,
        normalize_bench_angle,
    )
    from analyzer.constants import COEFF_ASSISTED, COEFF_PARTIAL


@dataclass
class BezierProfile:
    x0: float
    y0: float
    x1: float
    y1: float
    x2: float
    y2: float
    x3: float
    y3: float
    magnitude: float

    def __post_init__(self) -> None:
        if not all(
            math.isfinite(v)
            for v in (
                self.x0,
                self.y0,
                self.x1,
                self.y1,
                self.x2,
                self.y2,
                self.x3,
                self.y3,
                self.magnitude,
            )
        ):
            raise ValueError("Non-finite value in BezierProfile")
        if not (0.0 <= self.x0 < self.x1 < self.x2 < self.x3 <= 1.0):
            raise ValueError(
                f"Non-monotone or out-of-domain Bezier x profile: {self.x0}, {self.x1}, {self.x2}, {self.x3}"
            )
        if min(self.y0, self.y1, self.y2, self.y3) < 0.0:
            raise ValueError(
                f"Negative Bezier y control point: {self.y0}, {self.y1}, {self.y2}, {self.y3}"
            )
        if self.magnitude < 0.0:
            raise ValueError(f"Negative Bezier magnitude: {self.magnitude}")

    def _eval_xy(self, t: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
        u = 1.0 - t
        u2 = u * u
        u3 = u2 * u
        t2 = t * t
        t3 = t2 * t
        x = u3 * self.x0 + 3.0 * u2 * t * self.x1 + 3.0 * u * t2 * self.x2 + t3 * self.x3
        y = u3 * self.y0 + 3.0 * u2 * t * self.y1 + 3.0 * u * t2 * self.y2 + t3 * self.y3
        return x, y

    def exact_area(self) -> float:
        """Compute exact area integral int_0^1 y(t) x'(t) dt via 3-point Gauss-Legendre."""
        dx0 = self.x1 - self.x0
        dx1 = self.x2 - self.x1
        dx2 = self.x3 - self.x2
        area = 0.0
        for t, w in zip(_GL3_T, _GL3_W, strict=True):
            u = 1.0 - t
            u2 = u * u
            t2 = t * t
            y = (u2 * u) * self.y0 + 3.0 * u2 * t * self.y1 + 3.0 * u * t2 * self.y2 + (t2 * t) * self.y3
            xp = 3.0 * u2 * dx0 + 6.0 * u * t * dx1 + 3.0 * t2 * dx2
            area += w * y * xp
        return float(area)

    def stretched_area(self, x_cut: float = 0.3333) -> float:
        """Compute exact area integral int_{x0}^{min(x3, x_cut)} y(x^-1(x)) dx via GL3."""
        if x_cut <= self.x0:
            return 0.0
        if x_cut >= self.x3:
            return self.exact_area()

        lower, upper = 0.0, 1.0
        t_cut = 0.5
        for _ in range(50):
            u = 1.0 - t_cut
            x = (
                (u**3) * self.x0
                + 3.0 * (u**2) * t_cut * self.x1
                + 3.0 * u * (t_cut**2) * self.x2
                + (t_cut**3) * self.x3
            )
            if x == x_cut or (abs(x - x_cut) < 1e-12 and (upper - lower) < 1e-12):
                break
            if x < x_cut:
                lower = t_cut
            else:
                upper = t_cut
            t_cut = 0.5 * (lower + upper)

        dx0 = self.x1 - self.x0
        dx1 = self.x2 - self.x1
        dx2 = self.x3 - self.x2
        area = 0.0
        for tk, wk in zip(_GL3_T, _GL3_W, strict=True):
            t = t_cut * tk
            u = 1.0 - t
            u2 = u * u
            t2 = t * t
            y = (u2 * u) * self.y0 + 3.0 * u2 * t * self.y1 + 3.0 * u * t2 * self.y2 + (t2 * t) * self.y3
            xp = 3.0 * u2 * dx0 + 6.0 * u * t * dx1 + 3.0 * t2 * dx2
            area += (t_cut * wk) * y * xp
        return float(area)

    def partial_magnitude(self, x_cut: float = 0.3333) -> float:
        """Return effective magnitude int_0^{x_cut} B_{e,m}(x) dx in the stretched ROM zone."""
        total = self.exact_area()
        if total <= 0.0 or self.magnitude <= 0.0:
            return 0.0
        frac = min(1.0, max(0.0, self.stretched_area(x_cut) / total))
        return float(self.magnitude * frac)

    def get_curve(self, resolution: int = 50) -> np.ndarray:
        """Evaluate the area-normalized cubic Bezier tension curve at uniform parameter t."""
        t = np.linspace(0.0, 1.0, resolution)
        _, y = self._eval_xy(t)
        area = self.exact_area()

        if area > 0.0:
            return y * (self.magnitude / area)
        return np.zeros_like(y)

    def solve_y(self, target_x: float, tol: float = 1e-6, max_iter: int = 30) -> float:
        """Invert x(t) = target_x via bisection (requires x0 < x1 < x2 < x3) and evaluate y(t)."""
        if target_x < self.x0 or target_x > self.x3:
            return 0.0
        if target_x == self.x0:
            return float(self.y0)
        if target_x == self.x3:
            return float(self.y3)

        lower = 0.0
        upper = 1.0
        t = 0.5
        for _ in range(max_iter):
            u = 1.0 - t
            x = (
                (u**3) * self.x0
                + 3.0 * (u**2) * t * self.x1
                + 3.0 * u * (t**2) * self.x2
                + (t**3) * self.x3
            )
            if x == target_x or (abs(x - target_x) < tol and (upper - lower) < tol):
                break
            if x < target_x:
                lower = t
            else:
                upper = t
            t = 0.5 * (lower + upper)

        u = 1.0 - t
        return float(
            (u**3) * self.y0
            + 3.0 * (u**2) * t * self.y1
            + 3.0 * u * (t**2) * self.y2
            + (t**3) * self.y3
        )

    def get_physical_curve(self, resolution: int = 50) -> np.ndarray:
        """Sample the area-normalized tension curve on a uniform physical ROM grid x in [0, 1]."""
        area = self.exact_area()
        if area <= 0.0:
            return np.zeros(resolution, dtype=float)
        scale = self.magnitude / area
        x_grid = np.linspace(0.0, 1.0, resolution)
        return np.array([self.solve_y(float(xv)) * scale for xv in x_grid], dtype=float)


def _coerce_bezier_float(mapping: dict[str, Any], key: str, default: float) -> float:
    raw = mapping.get(key)
    if raw is None:
        return float(default)
    if isinstance(raw, bool):
        raise TypeError(f"Boolean is not valid for Bezier coordinate '{key}': {raw!r}")
    if isinstance(raw, str) and not raw.strip():
        raise ValueError(f"Blank string is not valid for Bezier coordinate '{key}'")
    return float(raw)


def coerce_muscles_distr(muscles_distr: dict[str, Any]) -> dict[str, "BezierProfile"]:
    """Convert raw muscle distribution entries to BezierProfile objects and enforce sum == 1.0."""
    if not isinstance(muscles_distr, dict):
        raise TypeError("muscles_distr must be a dictionary")
    new_distr: dict[str, BezierProfile] = {}
    for m, val in muscles_distr.items():
        if isinstance(val, bool):
            raise TypeError(f"Invalid muscle distribution entry for '{m}': {val!r}")
        if isinstance(val, (int, float)):
            new_distr[m] = BezierProfile(0.0, 1.0, 0.33, 1.0, 0.66, 1.0, 1.0, 1.0, float(val))
        elif isinstance(val, dict):
            new_distr[m] = BezierProfile(
                _coerce_bezier_float(val, "x0", 0.0),
                _coerce_bezier_float(val, "y0", 1.0),
                _coerce_bezier_float(val, "x1", 0.33),
                _coerce_bezier_float(val, "y1", 1.0),
                _coerce_bezier_float(val, "x2", 0.66),
                _coerce_bezier_float(val, "y2", 1.0),
                _coerce_bezier_float(val, "x3", 1.0),
                _coerce_bezier_float(val, "y3", 1.0),
                _coerce_bezier_float(val, "magnitude", 0.0),
            )
        elif isinstance(val, BezierProfile):
            new_distr[m] = val
        else:
            raise TypeError(f"Invalid muscle distribution entry for '{m}': {val!r}")

    total_mag = sum(tp.magnitude for tp in new_distr.values())
    if new_distr and total_mag <= 0.0:
        raise ValueError("Muscle distribution magnitudes must sum to a positive value.")
    if total_mag > 0 and abs(total_mag - 1.0) > 1e-12:
        new_distr = {
            m: BezierProfile(
                tp.x0, tp.y0, tp.x1, tp.y1, tp.x2, tp.y2, tp.x3, tp.y3, tp.magnitude / total_mag
            )
            for m, tp in new_distr.items()
        }
    return new_distr


@dataclass
class Exercise:
    name: str
    muscles_distr: dict[str, Any]
    fatigue: float
    load_coeff: float
    load_multiplier: float = 1.0
    load_offset: float = 0.0
    is_isolation: bool = False
    is_unilateral: bool = False
    angle_model: str | None = None
    angle: int | None = None
    default_angle: int = SM_BENCH_DEFAULT_ANGLE
    min_angle: int = SM_BENCH_MIN_ANGLE
    max_angle: int = SM_BENCH_MAX_ANGLE

    def __post_init__(self):
        if not all(
            math.isfinite(v)
            for v in (self.fatigue, self.load_coeff, self.load_multiplier, self.load_offset)
        ):
            raise ValueError("Non-finite parameter in Exercise")
        if self.fatigue < 0.0:
            raise ValueError(f"Negative exercise fatigue: {self.fatigue}")
        if self.load_coeff < 0.0:
            raise ValueError(f"Negative exercise load_coeff: {self.load_coeff}")
        if self.load_multiplier <= 0.0:
            raise ValueError(f"Non-positive exercise load_multiplier: {self.load_multiplier}")
        self.muscles_distr = coerce_muscles_distr(self.muscles_distr)

    def stretch_fraction(self, x_cut: float = 0.3333) -> float:
        """Return magnitude-weighted stretched-ROM area fraction across [0, x_cut]."""
        if not self.muscles_distr:
            return 0.3333
        weighted = 0.0
        total_mag = 0.0
        for prof in self.muscles_distr.values():
            if isinstance(prof, BezierProfile):
                area = prof.exact_area()
                if area > 0.0:
                    weighted += prof.magnitude * (prof.stretched_area(x_cut) / area)
                    total_mag += prof.magnitude
        return (weighted / total_mag) if total_mag > 0.0 else 0.3333



def find_base_sm_bench_exercise(exercises: list[Exercise]) -> Exercise | None:
    """Locate the parametric SM Bench template (or legacy SM entry) inside a DB."""
    for ex in exercises:
        if ex.angle_model == SM_BENCH_ANGLE_MODEL or ex.name.lower() == "sm bench":
            return ex
    for ex in exercises:
        if ex.name.lower() in LEGACY_SM_BENCH_NAMES:
            return ex
    return None


def build_sm_bench_exercise(
    angle_deg: int,
    base_exercise: Exercise | None = None,
    custom_name: str | None = None,
) -> Exercise:
    """Construct an Exercise for an integer Smith Machine Bench angle in [-30, 90]."""
    angle = normalize_bench_angle(angle_deg)
    evaluated = evaluate_sm_bench_functional(angle)
    load_mult = (
        base_exercise.load_multiplier
        if base_exercise is not None and base_exercise.load_multiplier > 0.0
        else 2.0
    )
    load_off = base_exercise.load_offset if base_exercise is not None else 20.0
    default_ang = (
        base_exercise.default_angle
        if base_exercise is not None
        else SM_BENCH_DEFAULT_ANGLE
    )
    return Exercise(
        name=custom_name or format_sm_bench_name(angle),
        muscles_distr=evaluated["muscles_distr"],
        fatigue=float(evaluated["fatigue"]),
        load_coeff=float(evaluated["load_coeff"]),
        load_multiplier=float(load_mult),
        load_offset=float(load_off),
        is_isolation=False,
        angle_model=SM_BENCH_ANGLE_MODEL,
        angle=angle,
        default_angle=default_ang,
        min_angle=SM_BENCH_MIN_ANGLE,
        max_angle=SM_BENCH_MAX_ANGLE,
    )


def expand_parametric_exercises_for_solver(db: list[Exercise]) -> list[Exercise]:
    """Expand parametric SM Bench entries into representative discrete angles for the SA solver."""
    expanded: list[Exercise] = []
    for ex in db:
        if ex.angle_model == SM_BENCH_ANGLE_MODEL and ex.name.lower() == "sm bench":
            for ang in SM_BENCH_SOLVER_ANGLES:
                expanded.append(build_sm_bench_exercise(ang, ex))
        else:
            expanded.append(ex)
    return expanded


import importlib.resources
import json
import os

exercises_list: list[Exercise] = []
_repo_data_path = os.path.join(
    os.path.dirname(__file__), "..", "..", "frontend", "src", "defaultExercises.json"
)
_raw_exercises_json: str | None = None
if os.path.exists(_repo_data_path):
    with open(_repo_data_path, "r", encoding="utf-8") as f:
        _raw_exercises_json = f.read()
else:
    try:
        _pkg_file = importlib.resources.files("analyzer").joinpath("defaultExercises.json")
        if _pkg_file.is_file():
            _raw_exercises_json = _pkg_file.read_text(encoding="utf-8")
    except (FileNotFoundError, ModuleNotFoundError, OSError):
        _raw_exercises_json = None

if _raw_exercises_json is not None:
    _data = json.loads(_raw_exercises_json)
    for _ex in _data:
        exercises_list.append(
            Exercise(
                name=_ex["name"],
                muscles_distr=_ex["muscles_distr"],
                fatigue=float(_ex["fatigue"]),
                load_coeff=float(_ex["load_coeff"]),
                load_multiplier=float(_ex.get("load_multiplier", 1.0)),
                load_offset=float(_ex.get("load_offset", 0.0)),
                is_isolation=bool(_ex.get("is_isolation", False)),
                is_unilateral=bool(_ex.get("is_unilateral", False)),
                angle_model=_ex.get("angle_model"),
                angle=int(_ex["angle"]) if _ex.get("angle") is not None else None,
                default_angle=int(_ex.get("default_angle", SM_BENCH_DEFAULT_ANGLE)),
                min_angle=int(_ex.get("min_angle", SM_BENCH_MIN_ANGLE)),
                max_angle=int(_ex.get("max_angle", SM_BENCH_MAX_ANGLE)),
            )
        )



@dataclass
class SetData:
    load: float
    base_reps: int
    assisted_reps: int = 0
    partial_reps: int = 0
    rpe: float = 9.0
    total_tut: float = 0.0
    effective_tut: float = 0.0
    fatigue: float = 0.0
    local_fatigue: float = 0.0
    dropset_id: str | None = None
    tuts: list[float] = field(default_factory=list)
    side: str | None = None

    def __post_init__(self) -> None:
        if not (math.isfinite(self.load) and math.isfinite(self.rpe)):
            raise ValueError(f"Non-finite SetData field: load={self.load}, rpe={self.rpe}")
        if self.base_reps < 0 or self.assisted_reps < 0 or self.partial_reps < 0:
            raise ValueError(
                f"Negative repetition count in SetData: {self.base_reps}, {self.assisted_reps}, {self.partial_reps}"
            )
        if self.rpe < 0.0:
            raise ValueError(f"Negative RPE in SetData: {self.rpe}")
        self.rpe = min(self.rpe, 10.0)
        if self.side is not None:
            norm_side = self.side.strip().upper()
            if norm_side not in ("L", "R"):
                raise ValueError(f"Invalid side in SetData: {self.side!r}")
            self.side = norm_side

    @property
    def effective_reps(self) -> float:
        rpe_clamped = min(10.0, max(0.0, self.rpe))
        eff_base = min(float(self.base_reps), max(0.0, rpe_clamped - 4.0))
        return (
            eff_base
            + (self.assisted_reps * COEFF_ASSISTED)
            + (self.partial_reps * COEFF_PARTIAL)
        )

    @property
    def total_reps(self) -> float:
        return (
            float(self.base_reps)
            + (self.assisted_reps * COEFF_ASSISTED)
            + (self.partial_reps * COEFF_PARTIAL)
        )


@dataclass
class WeekData:
    week_num: int
    sets: list[SetData] = field(default_factory=list)
    date: str | None = None
    skipped: bool = False


@dataclass
class WorkoutExercise:
    exercise_obj: Exercise
    raw_name: str
    session: int = 0
    rest_seconds: int = 120
    weeks: list[WeekData] = field(default_factory=list)
    concentric: float = 1.0
    shortening_pause: float = 0.0
    eccentric: float = 2.0
    lengthening_pause: float = 0.0
    is_unilateral: bool = False
