# How to Read the Workout Program

This document explains in natural language the notation used to write and interpret the workout programs within this project.

## General Structure
Each program is divided into **Days** (or training sessions), indicated by the `#` symbol followed by the day number (e.g., `# 1`, `# 2`).
Below each day, you can optionally include a `Dates:` block listing the calendar date (`DD-MM-YYYY`) of each microcycle/week for that session, followed by the exercises to perform. Each exercise is described by a text block consisting of a **header line** (which describes the exercise) and several **weekly progression lines** below it.

## Session Dates (Optional)
Right under each session header (`# 1`, `# 2`, ...), you can add a `Dates:` block to keep a time reference for macro and micro cycles:

```markdown
# 1
Dates:
05-01-2026
12-01-2026

# 2
Dates:
07-01-2026
```

- Each line under `Dates:` corresponds in order to Week 1, Week 2, etc. for all exercises in that session.
- Use `DD-MM-YYYY` (with optional inline `-- comment`), `-` as a placeholder for an undated performed microcycle, or `skip` (optionally `skip -- reason`) to mark an entire skipped session while keeping subsequent microcycles aligned across sessions without biasing strength or weekly metrics.

## Exercise Header
The first line of each block defines the basic parameters of the exercise. The information is separated by the `|` (pipe) symbol. The format is:

`Exercise Name | Rest Time | [Additional notes or Execution tempo]`

**Examples:**
- `Lat Machine | 3' | last half reps`: Indicates the "Lat Machine" exercise, with 3 minutes (3') of rest between sets. The note specifies to do "half repetitions" at the end of the set.
- `Cable French Press | 2' | 1-0-3-1`: "Cable French Press" exercise with 2 minutes of rest. The numbers indicate the *Execution tempo* (e.g., Concentric phase - Pause - Eccentric phase - Pause in seconds).
- `27 SM Bench | 3' | 1-1-2-1`: Smith Machine Bench Press at an exact **27°** bench incline. Any integer angle from `-30°` (decline) to `90°` (upright overhead) is supported (`Flat SM Bench` for `0°`, `<angle> SM Bench` or `SM Bench <angle>` for any integer angle); muscle distribution, Bézier tension curves, fatigue, and load coefficient are computed continuously from the bench angle functional. Legacy `30 SM Press` / `Spinte mp 30°` headers remain automatically supported.

## The Weeks (Progression)
The subsequent lines below the header indicate the **mesocycle weeks** (usually 4 or 5 lines, one for each week). Reading these lines from top to bottom allows you to see how the load or the number of repetitions progresses over time.

The basic structure of each weekly line is:
`[Load].. [Reps Set 1], [Reps Set 2], [Reps Set 3]`

**Basic Example:**
`20.. 10, 8, 7`
- **Load**: 20 (e.g., kg)
- **Set 1**: 10 reps
- **Set 2**: 8 reps
- **Set 3**: 7 reps

## Special Notations and Intensity Techniques

Depending on the workout, there might be more advanced syntaxes to indicate intensity techniques or weight changes:

### 1. Partial, Forced, or Cheating Reps
If you see the `+` symbol or parentheses `()`, they indicate "special" repetitions added to the normal ones completed by yourself, following what is specified in the exercise notes (e.g., last half reps, forced reps, with slight cheating, etc.).
- `90.. 9+2, 7+2`: With 90kg, the first set consists of 9 normal reps followed by 2 special reps. The second set is 7 normal reps + 2 special reps.
- `70.. 11(1), 10(2)`: An alternative notation with parentheses, with an equivalent meaning (e.g., 10 normal reps + 1 forced, 8 normal reps + 2 forced).

### 2. Drop Sets (Stripping)
When the load and/or repetitions are separated by the `/` symbol, it means there is a weight drop within the same set, without rest (Drop Set technique). This is often suggested with `ds` or `dds` (double drop set) in the notes.
- `60/45/35.. 11/7/8`: This represents a single set (double drop set). You start with 60kg for 11 reps, immediately drop to 45kg to do 7 reps, and finally drop to 35kg for the last 8 reps.

### 3. Load Variation Between Sets
Sometimes the weight is reduced (or increased) from one set to another (Backoff set). In this case, the new load is inserted inside the line before the relative repetitions.
- `35.. 5, 30.. 7`: The first set is performed with 35kg for 5 reps. After the rest, the weight is lowered to 30kg to do 7 reps in the second set.

### 4. Bodyweight Exercises
If the acronym `bw` (bodyweight) is present in the exercise notes, the "Load" indicated at the beginning of the line often represents the body weight recorded by the athlete in that week, serving as a reference for any overloads or weight variations.
- `79.. 10, 9`: Body weight of 79kg (no additional load), for two sets of 10 and 9 reps.

### 5. RPE and Delimiters
- Decimal numbers always use dot (`.`): `22.5..` for load, `@8.5` for RPE.
- Sets are always separated by comma (`,`): `100.. 10@8.5, 8@9, 6`.

### 6. Skipped Microcycles (`skip`)
- **Entire session skipped**: place `skip` (optionally `skip -- reason`) on its microcycle line inside the session's `Dates:` block. You do not need to repeat `skip` under each exercise — subsequent logged lines automatically align to the next microcycle, carry-forward (`85..`) and `eq` reference the last performed week, and Dashboard/CLI analytics exclude the skipped session rather than plotting a fake drop to zero.
- **Single exercise skipped**: write `skip` (optionally `skip -- reason`) as that exercise's weekly line to preserve alignment with the rest of the session while excluding the missing week from e1RM and progression trends.

### 7. Unilateral Exercises (`| U`) and Asymmetric Sets (`L` / `R`)
- Add a standalone `| U` flag to any exercise header to mark it as unilateral (`Leg Extension | 2' | 1-0-2-1 | U | partire dalla SX`). Natively unilateral DB exercises (`LRC`, `SA Bayesian Curl`, `SA High Cable Rear Delt`, `SA Pulley`, `SA Machine Pulldown`, forearm/armwrestling cable lifts, etc.) are automatically flagged (`is_unilateral: true`) without double-counting if `| U` is also written.
- **Metric scaling (symmetric unilateral set = both limbs)**: `Sets`, `Reps`, `Eff. Reps`, `e1RM`, and `Local Fatigue` stay `1.0x` (per-limb stimulus); `Tonnage` and `TUT` scale `2.0x` (total work across both limbs); `Systemic Fatigue (CNS)` scales `1.25x`.
- **Single-limb asymmetric sets (`L` / `R` suffix)**: append `L` or `R` to any set token performed on one limb only (e.g. `30.. 11+3, 9+3L` = 2 sets Left, 1 set Right → `1.5` average sets, `L:2.0 / R:1.0`, `1.0x` work and `0.625x` systemic fatigue on the single-limb set, preserving exact conservation `10L, 10R == 10`).

## A Complete Example

```markdown
# 1
Lat Machine | 3' | last half reps
90.. 9+2, 7+2
90.. 10+2, 8+2
```

**How to interpret this block?**
1. We are on **Day 1** of our workout program.
2. We have to perform the **Lat Machine** exercise.
3. The scheduled **rest** between sets is 3 minutes.
4. The goal indicated in the notes is to reach failure and then "squeeze" out additional **half repetitions**.
5. In **Week 1** (first line): We set a 90kg load. We do a first set of 9 full reps followed by 2 half reps. We rest for 3 minutes. We do the second set getting 7 full reps + 2 half reps.
6. In **Week 2** (second line): We keep the same load of 90kg. However, our body has adapted and we managed to do a greater number of full reps: 10 in the first set and 8 in the second, always performing the final 2 half reps.
