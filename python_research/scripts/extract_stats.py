#!/usr/bin/env python3
"""App-parity analytics extractor for Iron Stats logbooks and athlete profiles.

Read-only bridge that imports directly from Iron Stats's Python analyzer package
(`analyzer.parser`, `analyzer.metrics`, `analyzer.models`, `analyzer.constants`)
and reproduces the exact Dashboard KPIs, muscle distributions, Bézier ROM tension
profiles, compare-mode deltas, per-exercise progressions, and profile biometrics.
"""

from __future__ import annotations

import argparse
import datetime
import json
import math
import os
import re
import sys
from collections import defaultdict
from pathlib import Path
from typing import Any

DEFAULT_IRON_STATS_ROOT = Path(
    os.environ.get("IRON_STATS_ROOT", str(Path(__file__).resolve().parents[2]))
).expanduser()
DEFAULT_ATHLETE = "Lorenzo"
CURVE_RESOLUTION = 50
PARTIAL_ROM_CUTOFF = 0.3333

CIRCUMFERENCE_FIELDS: list[tuple[str, str, bool, str | None, str | None]] = [
    ("neck", "Neck", False, None, None),
    ("shoulders", "Shoulders", False, None, None),
    ("chest", "Chest", False, None, None),
    ("waist", "Waist", False, None, None),
    ("hips", "Hips", False, None, None),
    ("arm", "Arm", True, "armleft", "armright"),
    ("forearm", "Forearm", True, "forearmleft", "forearmright"),
    ("thigh", "Thigh", True, "thighleft", "thighright"),
    ("calf", "Calf", True, "calfleft", "calfright"),
]


def load_iron_stats_engine(root: Path) -> tuple[Any, Any, Any, Any, Any, float, float]:
    """Import Iron Stats analyzer modules directly from the read-only repo."""
    py_research = root / "python_research"
    if not (py_research / "analyzer").is_dir():
        sys.exit(f"ERROR: Iron Stats analyzer not found at '{py_research / 'analyzer'}'")
    py_str = str(py_research)
    if py_str not in sys.path:
        sys.path.insert(0, py_str)

    from analyzer.constants import (  # type: ignore[import-not-found]
        COEFF_ASSISTED,
        COEFF_PARTIAL,
        MUSCLES,
    )
    from analyzer.metrics import calculate_metrics  # type: ignore[import-not-found]
    from analyzer.models import (  # type: ignore[import-not-found]
        BezierProfile,
        exercises_list,
    )
    from analyzer.parser import analyze_workout_log  # type: ignore[import-not-found]

    return (
        analyze_workout_log,
        calculate_metrics,
        exercises_list,
        BezierProfile,
        MUSCLES,
        float(COEFF_ASSISTED),
        float(COEFF_PARTIAL),
    )


def resolve_programs_dir(root: Path, athlete: str) -> Path:
    base = root / "logbooks" / athlete
    programs_dir = base / "Programs"
    if programs_dir.is_dir():
        return programs_dir
    if base.is_dir():
        return base
    sys.exit(f"ERROR: Athlete logbooks directory not found at '{base}'")


def resolve_program_file(programs_dir: Path, program_spec: str) -> Path:
    candidate = Path(program_spec)
    if candidate.is_file():
        return candidate
    name = program_spec if program_spec.endswith(".md") else f"{program_spec}.md"
    direct = programs_dir / name
    if direct.is_file():
        return direct
    for p in sorted(programs_dir.glob("*.md")):
        if p.stem.lower() == program_spec.lower() or p.name.lower() == name.lower():
            return p
    available = ", ".join(p.stem for p in sorted(programs_dir.glob("*.md")))
    sys.exit(f"ERROR: Program '{program_spec}' not found in '{programs_dir}'. Available: {available}")


def extract_inline_comments(raw_log: str) -> list[tuple[int, str, str]]:
    """Extract qualitative `-- ...` notes alongside their session and raw context."""
    comments: list[tuple[int, str, str]] = []
    session = 0
    current_ex = ""
    week_counter = 0
    date_counter = 0
    in_dates = False
    session_skip_weeks: dict[int, set[int]] = defaultdict(set)
    for raw_line in raw_log.splitlines():
        line = raw_line.strip()
        if not line:
            continue
        if line.startswith("#") and not line.startswith("##"):
            m = re.search(r"\d+", line)
            session = int(m.group()) if m else session + 1
            current_ex = ""
            in_dates = False
            date_counter = 0
            continue
        if re.match(r"^dates:\s*$", line, re.IGNORECASE):
            in_dates = True
            date_counter = 0
            continue
        code_part = line.split("--", 1)[0].strip()
        is_skip = bool(re.match(r"^skip$", code_part, re.IGNORECASE))
        is_date = (
            code_part == "-"
            or bool(re.match(r"^\d{2}[-/]\d{2}[-/]\d{4}$", code_part))
            or bool(re.match(r"^\d{4}[-/]\d{2}[-/]\d{2}$", code_part))
        )
        if in_dates:
            if is_date or is_skip:
                date_counter += 1
                if is_skip:
                    session_skip_weeks[session].add(date_counter)
                if "--" in line:
                    note = line.split("--", 1)[1].strip()
                    if note:
                        tag = "skip" if is_skip else "Dates"
                        comments.append((session, f"{tag} (W{date_counter})", note))
                continue
            in_dates = False
        if "|" in code_part:
            current_ex = line.split("|", 1)[0].strip()
            week_counter = 0
            if "--" in line:
                note = line.split("--", 1)[1].strip()
                if note:
                    comments.append((session, f"{current_ex} (header)", note))
        elif current_ex and is_skip:
            week_counter += 1
            if "--" in line:
                note = line.split("--", 1)[1].strip()
                if note:
                    comments.append((session, f"{current_ex} (W{week_counter}, skip)", note))
        elif current_ex and (".." in code_part or re.match(r"^[\d.,()+/@\sLR]+$", code_part, re.IGNORECASE)):
            week_counter += 1
            while week_counter in session_skip_weeks[session]:
                week_counter += 1
            if "--" in line:
                note = line.split("--", 1)[1].strip()
                if note:
                    comments.append((session, f"{current_ex} (W{week_counter})", note))
    return comments


def get_skipped_sessions_by_week(
    workout_data: list[Any],
    target_session: int | None,
) -> dict[int, list[int]]:
    """Return mapping of week_num -> sorted session numbers fully skipped in that microcycle."""
    skipped_candidates: dict[int, set[int]] = defaultdict(set)
    performed_sessions: dict[int, set[int]] = defaultdict(set)
    for w_ex in workout_data:
        if target_session is not None and w_ex.session != target_session:
            continue
        for wk in w_ex.weeks:
            if getattr(wk, "skipped", False):
                skipped_candidates[wk.week_num].add(w_ex.session)
            elif wk.sets:
                performed_sessions[wk.week_num].add(w_ex.session)
    out: dict[int, list[int]] = {}
    for wk_num in sorted(skipped_candidates):
        fully_skipped = sorted(skipped_candidates[wk_num] - performed_sessions.get(wk_num, set()))
        if fully_skipped:
            out[wk_num] = fully_skipped
    return out


def get_sessions_and_weeks(
    workout_data: list[Any],
    target_session: int | None,
    include_partial_weeks: bool,
) -> tuple[list[int], list[int], list[int], bool]:
    """Replicate DashboardTab.jsx `getFullWeeksList` microcycle selection."""
    sessions_set: set[int] = set()
    all_weeks_set: set[int] = set()
    week_sessions: dict[int, set[int]] = defaultdict(set)

    for w_ex in workout_data:
        if target_session is not None and w_ex.session != target_session:
            continue
        for wk in w_ex.weeks:
            if getattr(wk, "skipped", False) or not wk.sets:
                continue
            sessions_set.add(w_ex.session)
            all_weeks_set.add(wk.week_num)
            week_sessions[wk.week_num].add(w_ex.session)

    sessions = sorted(sessions_set)
    all_weeks = sorted(all_weeks_set)

    if target_session is not None or include_partial_weeks or not sessions:
        return sessions, all_weeks, all_weeks, False

    full_weeks = [w for w in all_weeks if len(week_sessions[w]) == len(sessions)]
    if full_weeks:
        return sessions, all_weeks, full_weeks, False
    return sessions, all_weeks, all_weeks, True


def filter_weeks_range(
    weeks: list[int],
    week: int | None,
    week_from: int | None,
    week_to: int | None,
) -> list[int]:
    if week is not None:
        return [w for w in weeks if w == week]
    out = weeks
    if week_from is not None:
        out = [w for w in out if w >= week_from]
    if week_to is not None:
        out = [w for w in out if w <= week_to]
    return out


def round1(val: float) -> float:
    return round(float(val), 1)


def pct_delta(new_val: float, base_val: float) -> float | None:
    if base_val == 0:
        return None
    return round(((new_val - base_val) / abs(base_val)) * 100.0, 2)


def compute_weekly_buckets(
    workout_data: list[Any],
    calculate_metrics_fn: Any,
    target_session: int | None,
    active_weeks: list[int],
    target_macro: str | None,
    target_sub: str | None,
) -> list[dict[str, Any]]:
    week_dates: dict[int, list[str]] = defaultdict(list)
    for w_ex in workout_data:
        if target_session is not None and w_ex.session != target_session:
            continue
        for wk in w_ex.weeks:
            if wk.date and not getattr(wk, "skipped", False):
                week_dates[wk.week_num].append(wk.date)

    rows: list[dict[str, Any]] = []
    for w in active_weeks:
        m_rows = calculate_metrics_fn(workout_data, target_session, w, target_macro, target_sub)
        dates = sorted(week_dates.get(w, []))
        rows.append(
            {
                "week": w,
                "date_from": dates[0] if dates else None,
                "date_to": dates[-1] if dates else None,
                "volume": round1(sum(r["Volume"] for r in m_rows)),
                "effective_reps": round1(sum(r["Eff Reps"] for r in m_rows)),
                "tonnage": round1(sum(r["Tonnage"] for r in m_rows)),
                "effective_tonnage": round1(sum(r["Eff Tonnage"] for r in m_rows)),
                "weighted_tonnage": round1(sum(r["Weighted Tonnage"] for r in m_rows)),
                "effective_weighted_tonnage": round1(sum(r["Eff Weighted Tonnage"] for r in m_rows)),
                "tut": round1(sum(r["TUT"] for r in m_rows)),
                "effective_tut": round1(sum(r["Eff TUT"] for r in m_rows)),
                "sets": round1(sum(r["Sets"] for r in m_rows)),
                "fatigue": round1(sum(r["Fatigue"] for r in m_rows)),
                "local_fatigue": round1(sum(r.get("Local Fatigue", 0.0) for r in m_rows)),
            }
        )
    return rows


def summarize_kpis(weekly_rows: list[dict[str, Any]]) -> tuple[dict[str, float], dict[str, float | None]]:
    keys = [
        "volume",
        "effective_reps",
        "tonnage",
        "effective_tonnage",
        "weighted_tonnage",
        "effective_weighted_tonnage",
        "tut",
        "effective_tut",
        "sets",
        "fatigue",
        "local_fatigue",
    ]
    totals = {k: round1(sum(r[k] for r in weekly_rows)) for k in keys}
    trends: dict[str, float | None] = {}
    if len(weekly_rows) >= 2:
        first_row = weekly_rows[0]
        last_row = weekly_rows[-1]
        for k in keys:
            trends[k] = pct_delta(last_row[k], first_row[k])
    else:
        for k in keys:
            trends[k] = None
    return totals, trends


def compute_muscle_distribution(
    workout_data: list[Any],
    muscles_map: dict[str, str],
    target_session: int | None,
    active_weeks: list[int],
    target_macro: str | None,
    target_sub: str | None,
) -> list[dict[str, Any]]:
    """Replicate DashboardTab.jsx `computeMuscleDistribution` across all 3 modes."""
    allowed_weeks = set(active_weeks)
    macros: dict[str, dict[str, Any]] = {}

    for w_ex in workout_data:
        if target_session is not None and w_ex.session != target_session:
            continue
        ex = w_ex.exercise_obj
        for wk in w_ex.weeks:
            if wk.week_num not in allowed_weeks:
                continue
            for s in wk.sets:
                s_side = getattr(s, "side", None)
                stim_mult = 0.5 if s_side in ("L", "R") else 1.0
                for sub_muscle, distr in ex.muscles_distr.items():
                    macro = muscles_map.get(sub_muscle, "Other")
                    if target_macro and macro != target_macro:
                        continue
                    if target_sub and sub_muscle != target_sub:
                        continue
                    mag = float(distr.magnitude) if hasattr(distr, "magnitude") else float(distr)
                    if mag <= 0.0:
                        continue
                    entry = macros.setdefault(
                        macro,
                        {"effective": 0.0, "sets": 0.0, "volume": 0.0, "left_sets": 0.0, "right_sets": 0.0, "subs": {}},
                    )
                    entry["effective"] += s.effective_reps * stim_mult * mag
                    entry["sets"] += stim_mult * mag
                    entry["volume"] += s.total_reps * stim_mult * mag
                    if s_side != "R":
                        entry["left_sets"] += mag
                    if s_side != "L":
                        entry["right_sets"] += mag
                    sub_entry = entry["subs"].setdefault(
                        sub_muscle, {"effective": 0.0, "sets": 0.0, "volume": 0.0, "left_sets": 0.0, "right_sets": 0.0}
                    )
                    sub_entry["effective"] += s.effective_reps * stim_mult * mag
                    sub_entry["sets"] += stim_mult * mag
                    sub_entry["volume"] += s.total_reps * stim_mult * mag
                    if s_side != "R":
                        sub_entry["left_sets"] += mag
                    if s_side != "L":
                        sub_entry["right_sets"] += mag

    tot_eff = sum(v["effective"] for v in macros.values()) or 1.0
    tot_sets = sum(v["sets"] for v in macros.values()) or 1.0

    out: list[dict[str, Any]] = []
    for macro_name, data in sorted(macros.items(), key=lambda kv: kv[1]["effective"], reverse=True):
        subs = [
            {
                "name": sub_name,
                "effective_reps": round1(sd["effective"]),
                "sets": round1(sd["sets"]),
                "left_sets": round1(sd["left_sets"]),
                "right_sets": round1(sd["right_sets"]),
                "volume": round1(sd["volume"]),
                "eff_pct": round((sd["effective"] / tot_eff) * 100.0, 1),
                "sets_pct": round((sd["sets"] / tot_sets) * 100.0, 1),
            }
            for sub_name, sd in sorted(data["subs"].items(), key=lambda kv: kv[1]["effective"], reverse=True)
        ]
        out.append(
            {
                "name": macro_name,
                "effective_reps": round1(data["effective"]),
                "sets": round1(data["sets"]),
                "left_sets": round1(data["left_sets"]),
                "right_sets": round1(data["right_sets"]),
                "volume": round1(data["volume"]),
                "eff_pct": round((data["effective"] / tot_eff) * 100.0, 1),
                "sets_pct": round((data["sets"] / tot_sets) * 100.0, 1),
                "sub_muscles": subs,
            }
        )
    return out


def compute_tension_profiles(
    workout_data: list[Any],
    muscles_map: dict[str, str],
    coeff_assisted: float,
    coeff_partial: float,
    target_session: int | None,
    active_weeks: list[int],
    target_macro: str | None,
    target_sub: str | None,
    muscle_metric: str,
) -> list[dict[str, Any]]:
    """Replicate DashboardTab.jsx `cumulativeCurveData` on the 51-point ROM grid [0, 1]."""
    allowed_weeks = set(active_weeks)
    is_macro_view = target_macro is None
    partial_cutoff_idx = math.floor(CURVE_RESOLUTION * PARTIAL_ROM_CUTOFF)
    curves: dict[str, list[float]] = {}

    for w_ex in workout_data:
        if target_session is not None and w_ex.session != target_session:
            continue
        ex = w_ex.exercise_obj
        sum_base = 0.0
        sum_partial = 0.0
        for wk in w_ex.weeks:
            if wk.week_num not in allowed_weeks:
                continue
            for s in wk.sets:
                stim_mult = 0.5 if getattr(s, "side", None) in ("L", "R") else 1.0
                if muscle_metric == "effective":
                    eff_base = min(float(s.base_reps), max(0.0, float(s.rpe) - 4.0))
                    sum_base += (eff_base + s.assisted_reps * coeff_assisted) * stim_mult
                    sum_partial += float(s.partial_reps) * stim_mult
                elif muscle_metric == "volume":
                    sum_base += (float(s.base_reps) + s.assisted_reps * coeff_assisted) * stim_mult
                    sum_partial += float(s.partial_reps) * stim_mult
                else:
                    sum_base += stim_mult

        if sum_base == 0.0 and sum_partial == 0.0:
            continue

        total_with_partial = sum_base + sum_partial * coeff_partial
        for sub_muscle, distr in ex.muscles_distr.items():
            macro = muscles_map.get(sub_muscle, "Other")
            if target_macro and macro != target_macro:
                continue
            if target_sub and sub_muscle != target_sub:
                continue
            label = macro if is_macro_view else sub_muscle
            phys_curve = distr.get_physical_curve(resolution=CURVE_RESOLUTION + 1)
            acc = curves.setdefault(label, [0.0] * (CURVE_RESOLUTION + 1))
            for i in range(CURVE_RESOLUTION + 1):
                weight = total_with_partial if i <= partial_cutoff_idx else sum_base
                acc[i] += float(phys_curve[i]) * weight

    profiles: list[dict[str, Any]] = []
    for name, vals in curves.items():
        stretch_avg = sum(vals[0:17]) / 17.0
        mid_avg = sum(vals[17:34]) / 17.0
        short_avg = sum(vals[34:51]) / 17.0
        zone_sum = stretch_avg + mid_avg + short_avg
        stretch_pct = (stretch_avg / zone_sum * 100.0) if zone_sum > 0 else 0.0
        mid_pct = (mid_avg / zone_sum * 100.0) if zone_sum > 0 else 0.0
        short_pct = (short_avg / zone_sum * 100.0) if zone_sum > 0 else 0.0

        peak_idx = max(range(len(vals)), key=lambda idx: vals[idx])
        peak_rom = round((peak_idx / CURVE_RESOLUTION) * 100.0)

        if stretch_pct >= max(mid_pct, short_pct) + 6.0:
            bias = "Stretch-biased"
        elif short_pct >= max(stretch_pct, mid_pct) + 6.0:
            bias = "Shortened-biased"
        elif mid_pct >= max(stretch_pct, short_pct) + 6.0:
            bias = "Mid-range"
        else:
            bias = "Balanced"

        profiles.append(
            {
                "muscle": name,
                "rom_0": round(vals[0], 2),
                "rom_25": round(vals[12], 2),
                "rom_50": round(vals[25], 2),
                "rom_75": round(vals[38], 2),
                "rom_100": round(vals[50], 2),
                "stretch_pct": round(stretch_pct, 1),
                "mid_pct": round(mid_pct, 1),
                "short_pct": round(short_pct, 1),
                "peak_rom_pct": peak_rom,
                "peak_tension": round(vals[peak_idx], 2),
                "bias": bias,
                "integral": round(sum(vals) / CURVE_RESOLUTION, 1),
            }
        )

    profiles.sort(key=lambda p: p["integral"], reverse=True)
    return profiles


def format_set_compact(s: Any) -> str:
    load_s = f"{s.load:g}"
    reps_s = f"{s.base_reps + s.assisted_reps}"
    if s.assisted_reps > 0:
        reps_s += f"({s.assisted_reps})"
    if s.partial_reps > 0:
        reps_s += f"+{s.partial_reps}"
    if abs(s.rpe - 9.0) > 1e-6:
        reps_s += f"@{s.rpe:g}"
    if getattr(s, "side", None) in ("L", "R"):
        reps_s += s.side
    return f"{load_s}x{reps_s}"


def format_sets_list(sets: list[Any]) -> str:
    return ", ".join(format_set_compact(s) for s in sets)


def estimate_top_e1rm(sets: list[Any], load_multiplier: float, load_offset: float) -> float:
    best = 0.0
    for s in sets:
        actual_load = s.load * load_multiplier + load_offset
        if actual_load <= 0 or s.base_reps <= 0:
            continue
        e1rm = actual_load if s.base_reps == 1 else actual_load * (1.0 + s.base_reps / 30.0)
        best = max(best, e1rm)
    return round1(best)


def compute_session_breakdown(
    workout_data: list[Any],
    calculate_metrics_fn: Any,
    muscles_map: dict[str, str],
    active_weeks: list[int],
    target_session: int | None,
    target_macro: str | None,
    target_sub: str | None,
) -> list[dict[str, Any]]:
    allowed_weeks = set(active_weeks)
    sessions_data: dict[int, dict[str, Any]] = {}

    for w_ex in workout_data:
        if target_session is not None and w_ex.session != target_session:
            continue
        ex = w_ex.exercise_obj
        if target_macro and target_macro not in {muscles_map.get(m) for m in ex.muscles_distr}:
            continue
        if target_sub and target_sub not in ex.muscles_distr:
            continue
        s_entry = sessions_data.setdefault(
            w_ex.session,
            {
                "exercises": 0,
                "dates": set(),
                "rest_sec": 0.0,
                "last_rest_by_wk": {},
                "macros": set(),
                "weeks_present": set(),
            },
        )
        s_entry["exercises"] += 1
        for sub_m in ex.muscles_distr:
            s_entry["macros"].add(muscles_map.get(sub_m, "Other"))
        for wk in w_ex.weeks:
            if wk.week_num not in allowed_weeks or getattr(wk, "skipped", False) or not wk.sets:
                continue
            s_entry["weeks_present"].add(wk.week_num)
            if wk.date:
                s_entry["dates"].add(wk.date)
            s_entry["rest_sec"] += len(wk.sets) * w_ex.rest_seconds
            s_entry["last_rest_by_wk"][wk.week_num] = w_ex.rest_seconds

    out: list[dict[str, Any]] = []
    for sess_num in sorted(sessions_data.keys()):
        info = sessions_data[sess_num]
        rows: list[dict[str, Any]] = []
        for w in active_weeks:
            rows.extend(calculate_metrics_fn(workout_data, sess_num, w, target_macro, target_sub))
        n_weeks = max(1, len(info["weeks_present"]))
        tot_tut = sum(r["TUT"] for r in rows)
        trailing_rest = sum(info["last_rest_by_wk"].values())
        net_rest = max(0.0, info["rest_sec"] - trailing_rest)
        avg_work_rest_min = round1(((tot_tut + net_rest) / n_weeks) / 60.0)
        dates_sorted = sorted(info["dates"])
        out.append(
            {
                "session": sess_num,
                "exercises": info["exercises"],
                "weeks_count": len(info["weeks_present"]),
                "date_from": dates_sorted[0] if dates_sorted else None,
                "date_to": dates_sorted[-1] if dates_sorted else None,
                "sets_per_wk": round1(sum(r["Sets"] for r in rows) / n_weeks),
                "eff_reps_per_wk": round1(sum(r["Eff Reps"] for r in rows) / n_weeks),
                "eff_tonnage_per_wk": round1(sum(r["Eff Tonnage"] for r in rows) / n_weeks),
                "fatigue_per_wk": round1(sum(r["Fatigue"] for r in rows) / n_weeks),
                "local_fatigue_per_wk": round1(sum(r.get("Local Fatigue", 0.0) for r in rows) / n_weeks),
                "tut_per_wk": round1(tot_tut / n_weeks),
                "est_duration_min": avg_work_rest_min,
                "macros": sorted(info["macros"]),
            }
        )
    return out


def compute_exercise_details(
    workout_data: list[Any],
    muscles_map: dict[str, str],
    active_weeks: list[int],
    target_session: int | None,
    target_macro: str | None,
    target_sub: str | None,
    include_weeks_detail: bool,
) -> list[dict[str, Any]]:
    allowed_weeks = set(active_weeks)
    out: list[dict[str, Any]] = []

    for w_ex in workout_data:
        if target_session is not None and w_ex.session != target_session:
            continue
        ex = w_ex.exercise_obj
        if target_macro and target_macro not in {muscles_map.get(m) for m in ex.muscles_distr}:
            continue
        if target_sub and target_sub not in ex.muscles_distr:
            continue

        weeks_in_scope = [
            wk for wk in w_ex.weeks if wk.week_num in allowed_weeks and not getattr(wk, "skipped", False) and wk.sets
        ]
        if not weeks_in_scope:
            continue

        first_wk = weeks_in_scope[0]
        last_wk = weeks_in_scope[-1]
        e1rm_first = estimate_top_e1rm(first_wk.sets, ex.load_multiplier, ex.load_offset)
        e1rm_last = estimate_top_e1rm(last_wk.sets, ex.load_multiplier, ex.load_offset)
        e1rm_delta = pct_delta(e1rm_last, e1rm_first) if len(weeks_in_scope) >= 2 else None

        is_unilat = bool(getattr(w_ex, "is_unilateral", False) or getattr(ex, "is_unilateral", False))

        def _wk_mults(s_item: Any, unilat: bool = is_unilat) -> tuple[float, float, float]:
            s_side = getattr(s_item, "side", None)
            if s_side in ("L", "R"):
                return 0.5, 1.0, 0.625
            if unilat:
                return 1.0, 2.0, 1.25
            return 1.0, 1.0, 1.0

        last_eff_ton = round1(
            sum(((s.load * ex.load_multiplier) + ex.load_offset) * s.effective_reps * _wk_mults(s)[1] for s in last_wk.sets)
        )
        first_eff_ton = round1(
            sum(((s.load * ex.load_multiplier) + ex.load_offset) * s.effective_reps * _wk_mults(s)[1] for s in first_wk.sets)
        )
        eff_ton_delta = pct_delta(last_eff_ton, first_eff_ton) if len(weeks_in_scope) >= 2 else None

        tempo = f"{w_ex.concentric:g}-{w_ex.shortening_pause:g}-{w_ex.eccentric:g}-{w_ex.lengthening_pause:g}"
        rest_min = w_ex.rest_seconds // 60
        rest_rem = w_ex.rest_seconds % 60
        rest_str = f"{rest_min}'{rest_rem:02d}\"" if rest_rem else f"{rest_min}'"

        raw_parts = w_ex.raw_name.split("|")
        notes = " | ".join(p.strip() for p in raw_parts[2:]).strip() if len(raw_parts) > 2 else ""

        muscles_fmt = ", ".join(
            f"{m} {round(d.magnitude * 100)}%"
            for m, d in sorted(ex.muscles_distr.items(), key=lambda kv: kv[1].magnitude, reverse=True)
        )

        rec: dict[str, Any] = {
            "session": w_ex.session,
            "name": ex.name,
            "raw_header": w_ex.raw_name,
            "rest": rest_str,
            "tempo": tempo,
            "notes": notes,
            "is_isolation": ex.is_isolation,
            "is_unilateral": is_unilat,
            "fatigue_factor": ex.fatigue,
            "load_coeff": ex.load_coeff,
            "muscles": muscles_fmt,
            "weeks_logged": len(weeks_in_scope),
            "first_week": first_wk.week_num,
            "last_week": last_wk.week_num,
            "first_sets": format_sets_list(first_wk.sets),
            "last_sets": format_sets_list(last_wk.sets),
            "e1rm_first": e1rm_first,
            "e1rm_last": e1rm_last,
            "e1rm_delta_pct": e1rm_delta,
            "eff_ton_delta_pct": eff_ton_delta,
        }
        if include_weeks_detail:
            rec["weeks"] = [
                {
                    "week": wk.week_num,
                    "date": wk.date,
                    "sets": format_sets_list(wk.sets),
                    "eff_reps": round1(sum(s.effective_reps * _wk_mults(s)[0] for s in wk.sets)),
                    "eff_tonnage": round1(
                        sum(((s.load * ex.load_multiplier) + ex.load_offset) * s.effective_reps * _wk_mults(s)[1] for s in wk.sets)
                    ),
                    "fatigue": round1(sum(s.fatigue * _wk_mults(s)[2] for s in wk.sets)),
                    "local_fatigue": round1(sum(getattr(s, "local_fatigue", 0.0) * _wk_mults(s)[0] for s in wk.sets)),
                }
                for wk in weeks_in_scope
            ]
        out.append(rec)
    return out


def analyze_single_program(
    program_file: Path,
    engine: tuple[Any, Any, Any, Any, Any, float, float],
    target_session: int | None,
    week: int | None,
    week_from: int | None,
    week_to: int | None,
    include_partial_weeks: bool,
    target_macro: str | None,
    target_sub: str | None,
    muscle_metric: str,
    include_weeks_detail: bool,
    last_full_week_only: bool = False,
) -> dict[str, Any]:
    analyze_workout_log, calculate_metrics, exercises_list, _, muscles_map, coeff_ass, coeff_part = engine
    raw_log = program_file.read_text(encoding="utf-8")
    parsed = analyze_workout_log(raw_log, exercises_list)
    sessions, all_weeks, full_weeks, fell_back_to_partial = get_sessions_and_weeks(
        parsed, target_session, include_partial_weeks
    )
    active_weeks = filter_weeks_range(full_weeks, week, week_from, week_to)
    if last_full_week_only and active_weeks:
        active_weeks = [active_weeks[-1]]

    weekly_rows = compute_weekly_buckets(
        parsed, calculate_metrics, target_session, active_weeks, target_macro, target_sub
    )
    totals, trends = summarize_kpis(weekly_rows)
    muscle_dist = compute_muscle_distribution(
        parsed, muscles_map, target_session, active_weeks, target_macro, target_sub
    )
    tension_profiles = compute_tension_profiles(
        parsed,
        muscles_map,
        coeff_ass,
        coeff_part,
        target_session,
        active_weeks,
        target_macro,
        target_sub,
        muscle_metric,
    )
    session_breakdown = compute_session_breakdown(
        parsed, calculate_metrics, muscles_map, active_weeks, target_session, target_macro, target_sub
    )
    exercises = compute_exercise_details(
        parsed, muscles_map, active_weeks, target_session, target_macro, target_sub, include_weeks_detail
    )
    comments = extract_inline_comments(raw_log)
    if target_session is not None:
        comments = [c for c in comments if c[0] == target_session]

    all_dates = sorted({wk.date for w_ex in parsed for wk in w_ex.weeks if wk.date})
    today_iso = datetime.datetime.now(tz=datetime.UTC).astimezone().date().isoformat()
    future_dates = sorted({d for d in all_dates if d > today_iso})
    skipped_sessions = get_skipped_sessions_by_week(parsed, target_session)

    return {
        "program": program_file.stem,
        "path": str(program_file),
        "sessions": sessions,
        "all_weeks": all_weeks,
        "active_weeks": active_weeks,
        "skipped_sessions": {f"m{wk}": sess_list for wk, sess_list in skipped_sessions.items()},
        "fell_back_to_partial": fell_back_to_partial,
        "date_from": all_dates[0] if all_dates else None,
        "date_to": all_dates[-1] if all_dates else None,
        "future_dates": future_dates,
        "has_future_dates": bool(future_dates),
        "filters": {
            "session": target_session,
            "macro": target_macro,
            "sub": target_sub,
            "muscle_metric": muscle_metric,
        },
        "totals": totals,
        "trends_pct": trends,
        "weekly": weekly_rows,
        "muscle_distribution": muscle_dist,
        "tension_profiles": tension_profiles,
        "sessions_breakdown": session_breakdown,
        "exercises": exercises,
        "comments": [{"session": c[0], "context": c[1], "note": c[2]} for c in comments],
    }


def parse_profile_date(raw: str) -> str | None:
    s = raw.strip()
    m = re.match(r"^(\d{2})[-/](\d{2})[-/](\d{4})$", s)
    if m:
        return f"{m.group(3)}-{m.group(2)}-{m.group(1)}"
    if re.match(r"^\d{4}-\d{2}-\d{2}$", s):
        return s
    return None


def analyze_profile(root: Path, athlete: str) -> dict[str, Any]:
    """Replicate frontend `profileUtils.js` calculations on `<athlete>/profile.md`."""
    profile_path = root / "logbooks" / athlete / "profile.md"
    if not profile_path.is_file():
        return {"error": f"profile.md not found at '{profile_path}'"}

    scalars: dict[str, str] = {}
    logs: dict[str, list[tuple[str, float]]] = defaultdict(list)
    current_key: str | None = None

    for raw_line in profile_path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line:
            continue
        low = line.lower()
        if "," in line and current_key is not None:
            val_part, date_part = [p.strip() for p in line.split(",", 1)]
            iso = parse_profile_date(date_part)
            try:
                val = float(val_part)
            except ValueError:
                continue
            if iso:
                logs[current_key].append((iso, val))
        elif current_key in ("birthdate", "sex", "height", "avgsteps") and current_key not in scalars:
            scalars[current_key] = line
            current_key = None
        else:
            current_key = low

    for entries in logs.values():
        entries.sort(key=lambda item: item[0])

    def latest(key: str) -> tuple[float | None, str | None]:
        entries = logs.get(key, [])
        if not entries:
            return None, None
        return entries[-1][1], entries[-1][0]

    def first_val(key: str) -> float | None:
        entries = logs.get(key, [])
        return entries[0][1] if entries else None

    height_cm = float(scalars.get("height", "0") or 0)
    avg_steps = float(scalars.get("avgsteps", "0") or 0)
    birth_iso = parse_profile_date(scalars.get("birthdate", ""))
    age: int | None = None
    if birth_iso:
        dob = datetime.date.fromisoformat(birth_iso)
        today = datetime.datetime.now(tz=datetime.UTC).astimezone().date()
        age = today.year - dob.year - ((today.month, today.day) < (dob.month, dob.day))

    weight, weight_date = latest("weight")
    bf, bf_date = latest("bodyfat")

    w = weight or 0.0
    h_m = height_cm / 100.0 if height_cm > 0 else 0.0
    bmi = (w / (h_m * h_m)) if (w > 0 and h_m > 0) else 0.0
    if bmi == 0:
        bmi_cat = "—"
    elif bmi < 18.5:
        bmi_cat = "Underweight"
    elif bmi < 25:
        bmi_cat = "Normal"
    elif bmi < 30:
        bmi_cat = "Overweight"
    else:
        bmi_cat = "Obese"

    lbm = w * (1.0 - (bf or 0.0) / 100.0) if (w > 0 and bf is not None) else 0.0
    fm = max(0.0, w - lbm) if lbm > 0 else 0.0
    ffmi = (lbm / (h_m * h_m)) if (lbm > 0 and h_m > 0) else 0.0
    norm_ffmi = (ffmi + 6.1 * (1.8 - h_m)) if ffmi > 0 else 0.0
    if norm_ffmi == 0:
        ffmi_cat = "—"
    elif norm_ffmi >= 25:
        ffmi_cat = "Elite Natural"
    elif norm_ffmi >= 23:
        ffmi_cat = "Advanced"
    elif norm_ffmi >= 21:
        ffmi_cat = "Athletic"
    elif norm_ffmi >= 19:
        ffmi_cat = "Intermediate"
    elif norm_ffmi < 17:
        ffmi_cat = "Beginner"
    else:
        ffmi_cat = "Average"

    bmr = (370.0 + 21.6 * lbm) if lbm > 0 else 0.0
    tdee_base = bmr * 1.15
    steps_kcal = 0.04 * (w / 70.0) * avg_steps if w > 0 else 0.0
    tdee = tdee_base + steps_kcal

    shoulders, _ = latest("shoulders")
    chest, _ = latest("chest")
    waist, _ = latest("waist")

    whtr = (waist / height_cm) if (waist and height_cm) else 0.0
    vtaper = (shoulders / waist) if (shoulders and waist) else 0.0
    chest_waist = (chest / waist) if (chest and waist) else 0.0

    def scale_linear(val: float, min_v: float, max_v: float) -> int:
        if max_v == min_v:
            return 50
        raw = 25.0 + ((val - min_v) / (max_v - min_v)) * 70.0
        return round(min(99.0, max(20.0, raw)))

    circumferences: list[dict[str, Any]] = []
    asymmetries: list[dict[str, Any]] = []
    limb_avgs: dict[str, float] = {}

    for key, label, bilateral, left_k, right_k in CIRCUMFERENCE_FIELDS:
        if bilateral and left_k and right_k:
            lv, ld = latest(left_k)
            rv, rd = latest(right_k)
            avg_lr = ((lv + rv) / 2.0) if (lv and rv) else (lv or rv or 0.0)
            limb_avgs[key] = avg_lr
            diff = round((lv - rv), 2) if (lv is not None and rv is not None) else None
            diff_pct = pct_delta(lv, rv) if (lv is not None and rv is not None) else None
            circumferences.append(
                {
                    "part": label,
                    "left_cm": lv,
                    "right_cm": rv,
                    "avg_cm": round(avg_lr, 2) if avg_lr else None,
                    "diff_l_minus_r_cm": diff,
                    "diff_pct": diff_pct,
                    "date": ld or rd,
                }
            )
            if diff is not None and abs(diff) >= 0.3:
                asymmetries.append(
                    {"part": label, "left_cm": lv, "right_cm": rv, "diff_cm": diff, "diff_pct": diff_pct}
                )
        else:
            circ_val, d = latest(key)
            fv = first_val(key)
            circumferences.append(
                {
                    "part": label,
                    "value_cm": circ_val,
                    "delta_from_first_cm": round(circ_val - fv, 2) if (circ_val is not None and fv is not None) else None,
                    "date": d,
                }
            )

    radar = {
        "SHOULDERS": scale_linear((shoulders or 0.0) / height_cm, 0.58, 0.75) if height_cm else 20,
        "CHEST": scale_linear((chest or 0.0) / height_cm, 0.50, 0.66) if height_cm else 20,
        "ARMS": scale_linear(limb_avgs.get("arm", 0.0) / height_cm, 0.175, 0.255) if height_cm else 20,
        "WAIST": scale_linear(0.58 - ((waist or 0.0) / height_cm), 0.02, 0.17) if (waist and height_cm) else 20,
        "THIGHS": scale_linear(limb_avgs.get("thigh", 0.0) / height_cm, 0.275, 0.375) if height_cm else 20,
        "FFMI": scale_linear(norm_ffmi, 17.5, 25.5) if norm_ffmi else 20,
    }

    return {
        "athlete": athlete,
        "path": str(profile_path),
        "birthdate": birth_iso,
        "age": age,
        "sex": scalars.get("sex"),
        "height_cm": height_cm,
        "avg_steps": int(avg_steps),
        "weight_kg": weight,
        "weight_date": weight_date,
        "body_fat_pct": bf,
        "body_fat_date": bf_date,
        "bmi": round(bmi, 2),
        "bmi_category": bmi_cat,
        "lbm_kg": round(lbm, 2),
        "fat_mass_kg": round(fm, 2),
        "ffmi": round(ffmi, 2),
        "normalized_ffmi": round(norm_ffmi, 2),
        "ffmi_category": ffmi_cat,
        "bmr_katch_mcardle": round(bmr),
        "tdee_est": round(tdee),
        "tdee_baseline": round(tdee_base),
        "tdee_steps_kcal": round(steps_kcal),
        "waist_to_height": round(whtr, 3),
        "v_taper": round(vtaper, 2),
        "chest_to_waist": round(chest_waist, 2),
        "radar_scores": radar,
        "circumferences": circumferences,
        "notable_asymmetries": asymmetries,
        "weight_history": [{"date": d, "kg": v} for d, v in logs.get("weight", [])],
        "bodyfat_history": [{"date": d, "pct": v} for d, v in logs.get("bodyfat", [])],
    }


def list_programs(programs_dir: Path, engine: tuple[Any, Any, Any, Any, Any, float, float]) -> list[dict[str, Any]]:
    analyze_workout_log, _, exercises_list, _, _, _, _ = engine
    local_tz = datetime.datetime.now(tz=datetime.UTC).astimezone().tzinfo
    today_iso = datetime.datetime.now(tz=local_tz).date().isoformat()
    items: list[dict[str, Any]] = []
    for p in sorted(programs_dir.glob("*.md")):
        raw = p.read_text(encoding="utf-8")
        parsed = analyze_workout_log(raw, exercises_list)
        sessions, all_weeks, full_weeks, fell_back = get_sessions_and_weeks(parsed, None, False)
        dates = sorted({wk.date for w_ex in parsed for wk in w_ex.weeks if wk.date})
        future_dates = [d for d in dates if d > today_iso]
        mtime = datetime.datetime.fromtimestamp(p.stat().st_mtime, tz=local_tz).strftime("%Y-%m-%d")
        items.append(
            {
                "program": p.stem,
                "sessions": len(sessions),
                "exercises": len(parsed),
                "total_weeks": len(all_weeks),
                "full_microcycles": 0 if fell_back else len(full_weeks),
                "date_from": dates[0] if dates else "—",
                "date_to": dates[-1] if dates else "—",
                "has_future_dates": bool(future_dates),
                "modified": mtime,
            }
        )
    return items


def build_history(
    programs_dir: Path,
    engine: tuple[Any, Any, Any, Any, Any, float, float],
    target_macro: str | None,
    target_sub: str | None,
) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    for p in sorted(programs_dir.glob("*.md")):
        res = analyze_single_program(
            p,
            engine,
            target_session=None,
            week=None,
            week_from=None,
            week_to=None,
            include_partial_weeks=False,
            target_macro=target_macro,
            target_sub=target_sub,
            muscle_metric="effective",
            include_weeks_detail=False,
            last_full_week_only=True,
        )
        t = res["totals"]
        top_macros = ", ".join(
            f"{m['name']} {m['sets']:g}s/{m['eff_pct']}%" for m in res["muscle_distribution"][:4]
        )
        rows.append(
            {
                "program": res["program"],
                "sessions": len(res["sessions"]),
                "weeks": len(res["all_weeks"]),
                "ref_week": res["active_weeks"][-1] if res["active_weeks"] else None,
                "date_from": res["date_from"] or "—",
                "date_to": res["date_to"] or "—",
                "sets": t["sets"],
                "eff_reps": t["effective_reps"],
                "eff_tonnage": t["effective_tonnage"],
                "eff_w_tonnage": t["effective_weighted_tonnage"],
                "fatigue": t["fatigue"],
                "local_fatigue": t["local_fatigue"],
                "eff_tut": t["effective_tut"],
                "top_macros": top_macros,
            }
        )
    return rows


def render_delta(val: float | None) -> str:
    if val is None:
        return "—"
    sign = "+" if val >= 0 else ""
    return f"{sign}{val:.2f}%"


def render_program_md(res: dict[str, Any]) -> str:
    lines: list[str] = []
    wk_list = res["active_weeks"]
    wk_span = f"m{wk_list[0]}..m{wk_list[-1]} ({len(wk_list)} wk)" if wk_list else "none"
    date_span = f"{res['date_from']} -> {res['date_to']}" if res["date_from"] else "undated"
    f = res["filters"]
    filter_tags = [
        f"session={f['session']}" if f["session"] is not None else "session=ALL",
        f"macro={f['macro']}" if f["macro"] else "macro=ALL",
        f"sub={f['sub']}" if f["sub"] else "sub=ALL",
    ]
    lines.append(f"## Program `{res['program']}` | {len(res['sessions'])} sessions | {wk_span} | {date_span}")
    lines.append(f"- Filters: `{', '.join(filter_tags)}` | Partial-week fallback: `{res['fell_back_to_partial']}`")
    if res.get("skipped_sessions"):
        skip_parts = [
            f"{wk} ({', '.join(f'#{s}' for s in sess_list)})"
            for wk, sess_list in res["skipped_sessions"].items()
        ]
        lines.append(f"- Skipped sessions: {', '.join(skip_parts)}")
    if res.get("has_future_dates"):
        f_dates = ", ".join(res["future_dates"])
        lines.append(
            f"- **WARNING (Future-dated/pre-filled sessions)**: logbook contains dates > today (`{f_dates}`); "
            "metrics include planned/template entries not yet executed."
        )
    lines.append("")

    t = res["totals"]
    tr = res["trends_pct"]
    n_wk = max(1, len(wk_list))
    lines.append("### Dashboard KPIs (App Parity)")
    lines.append("| Metric | Total (Selected) | Avg / Microcycle | Trend (First -> Last) |")
    lines.append("| :--- | ---: | ---: | ---: |")
    kpi_rows = [
        ("Reps (Volume)", "volume", "reps"),
        ("Eff. Reps", "effective_reps", "reps"),
        ("Tonnage", "tonnage", "kg"),
        ("Eff. Tonnage", "effective_tonnage", "kg"),
        ("W. Tonnage", "weighted_tonnage", "kg"),
        ("Eff. W. Tonnage", "effective_weighted_tonnage", "kg"),
        ("TUT", "tut", "s"),
        ("Eff. TUT", "effective_tut", "s"),
        ("Volume (Sets)", "sets", "sets"),
        ("Systemic Fatigue (CNS)", "fatigue", ""),
        ("Local Fatigue (Tissue)", "local_fatigue", ""),
    ]
    for label, key, unit in kpi_rows:
        suffix = f" {unit}" if unit else ""
        avg_val = round1(t[key] / n_wk)
        lines.append(f"| {label} | {t[key]:,.1f}{suffix} | {avg_val:,.1f}{suffix} | {render_delta(tr[key])} |")
    lines.append("")

    if len(res["weekly"]) > 1:
        lines.append("### Weekly Progression (Microcycles)")
        lines.append("| Wk | Dates | Sets | Reps | Eff. Reps | Tonnage | Eff. Ton | Eff. W. Ton | TUT | Eff. TUT | Sys Fat | Loc Fat |")
        lines.append("| ---: | :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |")
        for r in res["weekly"]:
            d_str = f"{r['date_from']}..{r['date_to']}" if r["date_from"] else "—"
            lines.append(
                f"| m{r['week']} | {d_str} | {r['sets']:.1f} | {r['volume']:.1f} | {r['effective_reps']:.1f} | "
                f"{r['tonnage']:,.1f} | {r['effective_tonnage']:,.1f} | {r['effective_weighted_tonnage']:,.1f} | "
                f"{r['tut']:.1f} | {r['effective_tut']:.1f} | {r['fatigue']:,.1f} | {r['local_fatigue']:,.1f} |"
            )
        lines.append("")

    lines.append("### Muscle Group Distribution")
    lines.append("| Macro | Sets | Sets % | Eff. Reps | Eff % | Tot. Reps | Sub-muscles (Sets / Eff. Reps) |")
    lines.append("| :--- | ---: | ---: | ---: | ---: | ---: | :--- |")
    for m in res["muscle_distribution"]:
        def _fmt_sub(s: dict[str, Any]) -> str:
            asym = (
                f", L:{s['left_sets']:.1f}/R:{s['right_sets']:.1f}"
                if abs(s.get("left_sets", s["sets"]) - s.get("right_sets", s["sets"])) >= 0.05
                else ""
            )
            return f"{s['name']} ({s['sets']:.1f}s / {s['effective_reps']:.1f}er{asym})"
        subs_s = "; ".join(_fmt_sub(s) for s in m["sub_muscles"])
        lines.append(
            f"| {m['name']} | {m['sets']:.1f} | {m['sets_pct']:.1f}% | {m['effective_reps']:.1f} | "
            f"{m['eff_pct']:.1f}% | {m['volume']:.1f} | {subs_s} |"
        )
    lines.append("")

    lines.append(f"### Cumulative Tension Profiles across ROM (`metric={f['muscle_metric']}`)")
    lines.append("| Muscle | 0% | 25% | 50% | 75% | 100% | Stretch% (0-33) | Mid% (33-67) | Short% (67-100) | Peak ROM | Bias |")
    lines.append("| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | :--- |")
    for p in res["tension_profiles"]:
        lines.append(
            f"| {p['muscle']} | {p['rom_0']:.1f} | {p['rom_25']:.1f} | {p['rom_50']:.1f} | {p['rom_75']:.1f} | "
            f"{p['rom_100']:.1f} | {p['stretch_pct']:.1f}% | {p['mid_pct']:.1f}% | {p['short_pct']:.1f}% | "
            f"{p['peak_rom_pct']}% | {p['bias']} |"
        )
    lines.append("")

    lines.append("### Sessions Breakdown (Per-Microcycle Average)")
    lines.append("| Sess | Ex | Wks | Sets/wk | Eff.Reps/wk | Eff.Ton/wk | SysFat/wk | LocFat/wk | TUT/wk | Est.Min | Macros |")
    lines.append("| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | :--- |")
    for s in res["sessions_breakdown"]:
        lines.append(
            f"| #{s['session']} | {s['exercises']} | {s['weeks_count']} | {s['sets_per_wk']:.1f} | "
            f"{s['eff_reps_per_wk']:.1f} | {s['eff_tonnage_per_wk']:,.1f} | {s['fatigue_per_wk']:,.1f} | "
            f"{s['local_fatigue_per_wk']:,.1f} | {s['tut_per_wk']:.1f}s | {s['est_duration_min']:.1f}m | {', '.join(s['macros'])} |"
        )
    lines.append("")

    lines.append("### Exercises & Progression")
    lines.append("| Sess | Exercise | Rest | Tempo | Wk Span | First Wk Sets | Last Wk Sets | e1RM (1->L) | Eff.Ton Δ | Notes |")
    lines.append("| ---: | :--- | :--- | :--- | :--- | :--- | :--- | :--- | ---: | :--- |")
    for e in res["exercises"]:
        span = f"m{e['first_week']}->m{e['last_week']}" if e["first_week"] != e["last_week"] else f"m{e['first_week']}"
        e1rm_s = (
            f"{e['e1rm_first']:g}->{e['e1rm_last']:g} ({render_delta(e['e1rm_delta_pct'])})"
            if e["weeks_logged"] >= 2
            else f"{e['e1rm_last']:g}"
        )
        lines.append(
            f"| #{e['session']} | {e['name']} | {e['rest']} | {e['tempo']} | {span} | "
            f"`{e['first_sets']}` | `{e['last_sets']}` | {e1rm_s} | {render_delta(e['eff_ton_delta_pct'])} | {e['notes']} |"
        )
    lines.append("")

    if any("weeks" in e for e in res["exercises"]):
        lines.append("### Full Week-by-Week Exercise Log")
        for e in res["exercises"]:
            lines.append(f"- **#{e['session']} {e['name']}** (`{e['rest']}`, `{e['tempo']}`, {e['muscles']}):")
            for wk in e.get("weeks", []):
                d = f" [{wk['date']}]" if wk["date"] else ""
                lines.append(
                    f"  - `m{wk['week']}`{d}: `{wk['sets']}` | eff_reps={wk['eff_reps']:.1f}, "
                    f"eff_ton={wk['eff_tonnage']:,.1f}, sys_fat={wk['fatigue']:.1f}, loc_fat={wk['local_fatigue']:.1f}"
                )
        lines.append("")

    if res["comments"]:
        lines.append("### Inline Logbook Notes (`--`)")
        for c in res["comments"]:
            lines.append(f"- **#{c['session']} {c['context']}**: {c['note']}")
        lines.append("")

    return "\n".join(lines).rstrip()


def render_compare_md(res_a: dict[str, Any], res_b: dict[str, Any]) -> str:
    lines: list[str] = []
    wk_a = f"m{res_a['active_weeks'][-1]}" if res_a["active_weeks"] else "—"
    wk_b = f"m{res_b['active_weeks'][-1]}" if res_b["active_weeks"] else "—"
    lines.append(f"## Compare Mode (App Parity): `{res_a['program']}` ({wk_a}) vs `{res_b['program']}` ({wk_b})")
    for side in (res_a, res_b):
        if side.get("has_future_dates"):
            f_dates = ", ".join(side["future_dates"])
            lines.append(
                f"- **WARNING (`{side['program']}`)**: contains future-dated/pre-filled sessions (`{f_dates}`); "
                "comparison includes planned entries."
            )
    lines.append("")
    lines.append(f"| Metric | `{res_a['program']}` ({wk_a}) | `{res_b['program']}` ({wk_b}) | Δ (B vs A) |")
    lines.append("| :--- | ---: | ---: | ---: |")
    kpi_rows = [
        ("Reps (Volume)", "volume", "reps"),
        ("Eff. Reps", "effective_reps", "reps"),
        ("Tonnage", "tonnage", "kg"),
        ("Eff. Tonnage", "effective_tonnage", "kg"),
        ("W. Tonnage", "weighted_tonnage", "kg"),
        ("Eff. W. Tonnage", "effective_weighted_tonnage", "kg"),
        ("TUT", "tut", "s"),
        ("Eff. TUT", "effective_tut", "s"),
        ("Volume (Sets)", "sets", "sets"),
        ("Systemic Fatigue (CNS)", "fatigue", ""),
        ("Local Fatigue (Tissue)", "local_fatigue", ""),
    ]
    for label, key, unit in kpi_rows:
        va = res_a["totals"][key]
        vb = res_b["totals"][key]
        suffix = f" {unit}" if unit else ""
        lines.append(f"| {label} | {va:,.1f}{suffix} | {vb:,.1f}{suffix} | {render_delta(pct_delta(vb, va))} |")
    lines.append("")

    map_a = {m["name"]: m for m in res_a["muscle_distribution"]}
    map_b = {m["name"]: m for m in res_b["muscle_distribution"]}
    all_m = sorted(set(map_a) | set(map_b), key=lambda m: (map_b.get(m, {}).get("effective_reps", 0.0)), reverse=True)
    lines.append("### Muscle Distribution Shift (Sets & Eff. Reps)")
    lines.append("| Macro | A Sets | B Sets | Δ Sets | A Eff.Reps | B Eff.Reps | Δ Eff.Reps |")
    lines.append("| :--- | ---: | ---: | ---: | ---: | ---: | ---: |")
    for m in all_m:
        sa = map_a.get(m, {}).get("sets", 0.0)
        sb = map_b.get(m, {}).get("sets", 0.0)
        ea = map_a.get(m, {}).get("effective_reps", 0.0)
        eb = map_b.get(m, {}).get("effective_reps", 0.0)
        lines.append(
            f"| {m} | {sa:.1f} | {sb:.1f} | {render_delta(pct_delta(sb, sa))} | "
            f"{ea:.1f} | {eb:.1f} | {render_delta(pct_delta(eb, ea))} |"
        )
    return "\n".join(lines)


def render_profile_md(prof: dict[str, Any]) -> str:
    if "error" in prof:
        return f"## Athlete Profile\n- {prof['error']}"
    lines = [
        f"## Athlete Profile (`{prof['athlete']}`)",
        f"- **Core**: {prof['sex']} | DOB `{prof['birthdate']}` (age {prof['age']}) | Height `{prof['height_cm']:g} cm` | Avg Steps `{prof['avg_steps']}`",
        f"- **Composition**: Weight `{prof['weight_kg']} kg` ({prof['weight_date']}) | BF `{prof['body_fat_pct']}%` ({prof['body_fat_date']}) | LBM `{prof['lbm_kg']} kg` | FM `{prof['fat_mass_kg']} kg`",
        f"- **Indices**: BMI `{prof['bmi']}` ({prof['bmi_category']}) | FFMI `{prof['ffmi']}` | Norm. FFMI `{prof['normalized_ffmi']}` ({prof['ffmi_category']})",
        f"- **Energy (Iron Stats Profile Model)**: Katch-McArdle BMR `{prof['bmr_katch_mcardle']} kcal` | TDEE `{prof['tdee_est']} kcal` (`{prof['tdee_baseline']}` base + `{prof['tdee_steps_kcal']}` steps)",
        f"- **Proportions**: V-Taper `{prof['v_taper']}` | Chest/Waist `{prof['chest_to_waist']}` | Waist/Height `{prof['waist_to_height']}`",
        "- **Radar (20-99)**: " + " | ".join(f"{k} `{v}`" for k, v in prof["radar_scores"].items()),
        "",
        "### Circumferences & Bilateral Symmetry",
        "| Part | Value / Left | Right | Diff (L-R) | Date |",
        "| :--- | ---: | ---: | ---: | :--- |",
    ]
    for c in prof["circumferences"]:
        if "left_cm" in c:
            diff_s = f"{c['diff_l_minus_r_cm']:+.1f} cm ({render_delta(c['diff_pct'])})" if c["diff_l_minus_r_cm"] is not None else "—"
            lines.append(f"| {c['part']} | {c['left_cm']} cm | {c['right_cm']} cm | {diff_s} | {c['date'] or '—'} |")
        else:
            d_s = f"{c['delta_from_first_cm']:+.1f} cm" if c["delta_from_first_cm"] is not None else "—"
            lines.append(f"| {c['part']} | {c['value_cm']} cm | — | Δinit {d_s} | {c['date'] or '—'} |")
    return "\n".join(lines)


def main() -> int:
    parser = argparse.ArgumentParser(description="Extract app-parity Iron Stats analytics (read-only).")
    parser.add_argument("--program", type=str, help="Program name (e.g. S4M1, S3M3) or path to .md logbook")
    parser.add_argument("--compare", type=str, help="Second program for app-parity Compare Mode (B vs A)")
    parser.add_argument("--list", action="store_true", help="List available logbooks with session/week/date metadata")
    parser.add_argument("--history", action="store_true", help="Longitudinal comparison across all logbooks")
    parser.add_argument("--profile", action="store_true", help="Parse and compute athlete profile.md biometrics")
    parser.add_argument("--session", type=int, help="Filter by session number (e.g. 1..5)")
    parser.add_argument("--week", type=int, help="Filter to a single microcycle/week number")
    parser.add_argument("--week-from", type=int, help="Filter microcycles >= week-from")
    parser.add_argument("--week-to", type=int, help="Filter microcycles <= week-to")
    parser.add_argument("--compare-week", type=int, help="Explicit microcycle week for --compare Program B")
    parser.add_argument("--include-partial-weeks", action="store_true", help="Include incomplete microcycles")
    parser.add_argument("--macro", type=str, help="Filter by macro muscle group (e.g. Chest, Back, Legs)")
    parser.add_argument("--sub", type=str, help="Filter by sub-muscle (e.g. Clavicular Head, Latissimus Dorsi)")
    parser.add_argument(
        "--muscle-metric",
        choices=("effective", "sets", "volume"),
        default="effective",
        help="Metric weighting for Bézier tension profiles (default: effective)",
    )
    parser.add_argument("--weeks-detail", action="store_true", help="Include full week-by-week log per exercise")
    parser.add_argument("--athlete", type=str, default=DEFAULT_ATHLETE, help="Athlete profile folder (default: Lorenzo)")
    parser.add_argument("--iron-stats-root", type=Path, default=DEFAULT_IRON_STATS_ROOT, help="Iron Stats repo root")
    parser.add_argument("--format", choices=("md", "json"), default="md", help="Output format (default: md)")
    args = parser.parse_args()

    if not any([args.list, args.history, args.program, args.profile]):
        parser.error("Specify at least one of --list, --history, --program, or --profile.")

    engine = load_iron_stats_engine(args.iron_stats_root)
    programs_dir = resolve_programs_dir(args.iron_stats_root, args.athlete)

    payload: dict[str, Any] = {}
    md_blocks: list[str] = []

    if args.list:
        items = list_programs(programs_dir, engine)
        payload["programs"] = items
        lines = [
            f"## Available Logbooks (`{args.athlete}` — `{programs_dir}`)",
            "| Program | Sessions | Exercises | Total Wks | Full Microcycles | Date Span | Modified |",
            "| :--- | ---: | ---: | ---: | ---: | :--- | :--- |",
        ]
        for it in items:
            span_s = f"{it['date_from']} -> {it['date_to']}"
            if it.get("has_future_dates"):
                span_s += " [FUTURE/PLANNED]"
            lines.append(
                f"| `{it['program']}` | {it['sessions']} | {it['exercises']} | {it['total_weeks']} | "
                f"{it['full_microcycles']} | {span_s} | {it['modified']} |"
            )
        md_blocks.append("\n".join(lines))

    if args.history:
        hist = build_history(programs_dir, engine, args.macro, args.sub)
        payload["history"] = hist
        lines = [
            f"## Longitudinal Program History (`{args.athlete}` — Last Full Microcycle per Program)",
            "| Program | Sess | Wks | Ref Wk | Dates | Sets | Eff.Reps | Eff.Ton | Eff.W.Ton | Sys Fat | Loc Fat | Eff.TUT | Top Macros |",
            "| :--- | ---: | ---: | ---: | :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | :--- |",
        ]
        for h in hist:
            rw = f"m{h['ref_week']}" if h["ref_week"] is not None else "—"
            lines.append(
                f"| `{h['program']}` | {h['sessions']} | {h['weeks']} | {rw} | {h['date_from']}..{h['date_to']} | "
                f"{h['sets']:.1f} | {h['eff_reps']:.1f} | {h['eff_tonnage']:,.1f} | {h['eff_w_tonnage']:,.1f} | "
                f"{h['fatigue']:,.1f} | {h['local_fatigue']:,.1f} | {h['eff_tut']:.1f}s | {h['top_macros']} |"
            )
        md_blocks.append("\n".join(lines))

    if args.program:
        prog_a_file = resolve_program_file(programs_dir, args.program)
        if args.compare:
            prog_b_file = resolve_program_file(programs_dir, args.compare)
            res_a = analyze_single_program(
                prog_a_file,
                engine,
                args.session,
                args.week,
                args.week_from,
                args.week_to,
                args.include_partial_weeks,
                args.macro,
                args.sub,
                args.muscle_metric,
                False,
                last_full_week_only=(args.week is None and args.week_from is None and args.week_to is None),
            )
            res_b = analyze_single_program(
                prog_b_file,
                engine,
                args.session,
                args.compare_week,
                None,
                None,
                args.include_partial_weeks,
                args.macro,
                args.sub,
                args.muscle_metric,
                False,
                last_full_week_only=(args.compare_week is None),
            )
            payload["compare"] = {"program_a": res_a, "program_b": res_b}
            md_blocks.append(render_compare_md(res_a, res_b))
        else:
            res = analyze_single_program(
                prog_a_file,
                engine,
                args.session,
                args.week,
                args.week_from,
                args.week_to,
                args.include_partial_weeks,
                args.macro,
                args.sub,
                args.muscle_metric,
                args.weeks_detail,
            )
            payload["analysis"] = res
            md_blocks.append(render_program_md(res))

    if args.profile:
        prof = analyze_profile(args.iron_stats_root, args.athlete)
        payload["profile"] = prof
        md_blocks.append(render_profile_md(prof))

    if args.format == "json":
        print(json.dumps(payload, indent=2, ensure_ascii=False))
    else:
        print("\n\n".join(md_blocks))
    return 0


if __name__ == "__main__":
    sys.exit(main())
