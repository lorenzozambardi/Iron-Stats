import argparse
import sys

from .metrics import calculate_metrics
from .models import exercises_list
from .parser import analyze_workout_log


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--session", type=int)
    parser.add_argument("--week", type=int)
    parser.add_argument("--macro", type=str)
    parser.add_argument("--sub", type=str)
    parser.add_argument("--file", type=str)

    args = parser.parse_args()

    if args.file:
        try:
            with open(args.file, encoding="utf-8") as f:
                raw_log = f.read()
        except OSError as exc:
            sys.exit(f"Error reading file '{args.file}': {exc}")
    else:
        raw_log = sys.stdin.read() if not sys.stdin.isatty() else ""

    if not raw_log.strip():
        sys.exit("No input.")

    parsed = analyze_workout_log(raw_log, exercises_list)
    metrics = calculate_metrics(parsed, args.session, args.week, args.macro, args.sub)

    print(
        f"\n{'Session':<10} | {'Exercise':<25} | {'Week':<10} | {'Volume':<10} | {'Tonnage':<15} | {'Eff Tonnage':<15} | {'Sys Fatigue':<12} | {'Loc Fatigue':<12} | {'TUT':<12} | {'Eff TUT':<12} | {'Sets':<10}\n"
        + "-" * 179
    )

    tv, tt, tet, tf, tlf, ttut, etut, tsets = 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0

    for m in metrics:
        tv += m["Volume"]
        tt += m["Tonnage"]
        tet += m["Eff Tonnage"]
        tf += m["Fatigue"]
        tlf += m["Local Fatigue"]
        ttut += m["TUT"]
        etut += m["Eff TUT"]
        tsets += m["Sets"]
        print(
            f"{m['Session']:<10} | {m['Name']:<25} | {m['Week']:<10} | {m['Volume']:<10.2f} | {m['Tonnage']:<15.2f} | {m['Eff Tonnage']:<15.2f} | {m['Fatigue']:<12.2f} | {m['Local Fatigue']:<12.2f} | {m['TUT']:<12.1f} | {m['Eff TUT']:<12.1f} | {m['Sets']:<10.2f}"
        )

    print(
        "-" * 179
        + f"\n{'TOTAL':<10} | {'':<25} | {'':<10} | {tv:<10.2f} | {tt:<15.2f} | {tet:<15.2f} | {tf:<12.2f} | {tlf:<12.2f} | {ttut:<12.1f} | {etut:<12.1f} | {tsets:<10.2f}"
    )


if __name__ == "__main__":
    main()
