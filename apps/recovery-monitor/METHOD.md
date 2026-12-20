# Method: how Recovery Monitor reaches every number

This is the specification an independent reviewer should check the code against. Every parameter named here lives in `src/engine/config.ts`; the analysis records the full config and its hash, so a result can always be traced back to the exact rules that produced it.

## 0. Determinism

- No clock: "today" is the last day with data in the export.
- No randomness except bootstrap resampling, which uses a seeded generator (`mulberry32`). Each interval has its own seed: `hash("<marker>|<session type>|<k>", evaluation.seed)`.
- Every number in the output is rounded to 4 decimals before it is written, so float noise in the last bits cannot change the file.
- The output carries `engineVersion`, `configHash` and `inputFingerprint` (a hash of every record kept). Same export + same engine + same config ⇒ byte-identical `analysis.json` (the CLI also writes its SHA-256). This is tested on a synthetic export and was checked on a real one, in Node and in Chrome.

## 1. Reading the export (`parse/`)

- `export.zip` is streamed (fflate + saxes); nothing is uploaded anywhere.
- Kept record types: HeartRate, RestingHeartRate, WalkingHeartRateAverage, RespiratoryRate, AppleSleepingWristTemperature, OxygenSaturation, AppleSleepingBreathingDisturbances, HeartRateRecoveryOneMinute, VO2Max, workout effort scores, HeartRateVariabilitySDNN (with its beat times) and SleepAnalysis (with stage and time zone).
- Records nested inside `<Workout>` and `<WorkoutActivity>` are skipped; they duplicate the top-level ones.
- A source counts as the watch if its name contains "Watch" or its device string says `model:Watch`.
- RMSSD is rebuilt from the `InstantaneousBeatsPerMinute` times inside each HRV reading. Intervals outside 300–2000 ms, or more than 25% from the reading's median interval, are dropped.
- Workout weather is converted to °C and percent.
- GPS routes are read only for running workouts. Speed is the device speed if present, otherwise it is derived from positions. Gaps over 10 s are left empty.

## 2. Cleaning (`clean.ts`, `analyze.ts`)

- **Duplicate workouts.** Two workouts that overlap by at least half of the shorter one are duplicates. The watch workout wins over other apps; otherwise the one with heart rate and route data wins. Two watch workouts are both kept.
- **Home time zone** is the most common sleep time zone. Days in another zone, plus `exclusions.travelPadDays` either side, are excluded from baselines.
- **Possible illness.** A night is flagged when wrist temperature is ≥ `illnessTempC` above its prior 28-night median and another marker (sleeping HR, breathing rate, resting HR) is ≥ `illnessOtherSd` robust SDs (MAD-based) above its own. The flagged night plus `illnessPadDays` after it are excluded from baselines.
- **Analysis span** starts at the first night with watch sleep data. Sessions before it are counted, then left out.

## 3. Sessions and classification (`sessions.ts`)

- Workouts less than `sessions.mergeGapMin` apart form one session. A session is a run if it has at least `minRunMin` running minutes.
- **Personal references**:
  - HR max = the `hrMaxRank`-th highest session peak (2nd by default: robust to one bad reading).
  - Resting HR = median of Apple resting HR.
  - Fast = the `fastSpeedQuantile` quantile of moving GPS speed (> `movingSpeedMs`).
- **Heart rate within a session**:
  - Dense samples (≥ 4 per minute) give TRIMP from the samples and minutes above 75/80/85/90% of HR max.
  - Otherwise TRIMP comes from the workout average, and minutes-in-zone are not reported.
  - TRIMP = Σ minutes × HRr × 0.64·e^(1.92·HRr), where HRr = (HR − rest) / (max − rest).
- **Typical run length** = median run minutes and median km of runs in the previous `typicalWindowDays` days. If there are fewer than `typicalMinSessions`, all earlier runs are used.
- **Hard**:
  - *Sustained*: main-part average HR ≥ `sustainedHrFrac` × HR max, with ≥ `sustainedMinMin` running minutes.
  - *Repeated*: peak ≥ `repeatedPeakFrac` × HR max, with ≥ `repeatedFastMin` minutes of fast running in bouts ≥ `fastBoutSec`.
- **Long**: running minutes ≥ `longRel` × typical (and ≥ `longMinMin`), or km ≥ `longRel` × typical km (and ≥ `longMinKm`), or minutes ≥ `longAbsMin`.
- **Session types**:
  - hard + long → `hard+long`; hard only → `hard`; long only → `long`; neither → `easy`.
  - A run without HR → `run-nodata`; anything else → `other`.
  - "Demanding" = hard, hard+long, long. When one day holds several types, the most demanding one counts.

## 4. Nights and daily values (`nights.ts`)

- Watch sleep records less than `nights.sessionGapMin` apart form one sleep session. It counts as a night if its midpoint falls between 20:00 and 12:00, and it is keyed to the local day you woke up.
- **Sleeping HR** = mean of instantaneous watch HR samples inside *asleep* intervals, excluding samples during a workout or in the 15 min after one. It needs ≥ `minHrSamples` samples and ≥ `minAsleepH` hours asleep.
- **Lowest sleeping HR** = the lowest mean of 5 consecutive samples.
- **Breathing rate** = median of the night's watch readings (≥ 5). Blood oxygen = median (≥ 3).
- **HRV** = mean of ln(SDNN) and mean of ln(RMSSD) over the night's readings.
- Wrist temperature and breathing disturbances are assigned by end day. Apple resting HR and walking HR are daily.

## 5. Baseline, noise and smallest worthwhile change (`evaluate.ts`)

- **Affected days**: day 0 to day `affectedAfterDays` after any demanding session. They are never used in a baseline.
- **Baseline** for day d = median of the marker on the previous `baselineDays` days that are neither affected nor excluded. If there are fewer than `baselineMinValues` such days, the window is extended to `baselineExtendDays`.
- **Clean days** for noise are ≥ `noiseCleanDays` after any demanding session and not excluded.
- **Noise SD** = SD of (value − baseline) on clean days. Smallest worthwhile change (SWC) = 0.5 × noise SD. `sd3` = SD of 3-day rolling means of those deviations.

## 6. Response to each session type

1. **Session by session (event study).**
   - For every session of type c (one per day, not excluded), the deviation on day d+k is value(d+k) − baseline(d), for k = `kMin`…`kMax`.
   - Mean across sessions, with a 95% percentile bootstrap interval (`bootstrapReps` resamples).
   - A pooled response is also computed: each session's mean deviation over nights 1–2 (coded k = 1.5).
2. **All days at once (distributed-lag regression).**
   - Model: deviation(d) on indicators "a session of type c happened at lag L" for each type and L = 0…4, plus a fixed effect for each `dlBlockDays`-day block (slow drift).
   - Newey-West standard errors with lag `dlHacLag`.
   - A second model pools lags 1–2 and 3–4.
   - Overlapping sessions are separated here. If the design is collinear (for example a perfectly regular weekly schedule), the regression returns no coefficient rather than a wrong one.

## 7. Tiers: which markers you can depend on

All effects are expressed in units of the marker's own noise SD. "Directional" means the 95% interval excludes zero on the side research expects (`dir` in `markers.ts`). Markers with no expected direction are tested two-sided.

The first rule that applies decides the tier:

1. **Not enough data**: coverage below `tierMinCoverage`, or fewer than `tierMinSessions` hard sessions with values.
2. **Too noisy (wrong direction)**: the pooled nights 1–2 response after hard sessions has an interval excluding zero on the *opposite* side.
3. **Dependable**: a directional marker, after *hard* sessions, with
   - a session-by-session effect ≥ `dependableMinStdEffect` (k = 1, 1–2 pooled or 2), **and**
   - a regression effect ≥ `dependableMinStdEffect` (lag 1, 1–2 or 2).
4. **Supporting**: a directional marker with
   - a session-by-session effect ≥ `supportingMinStdEffect` after hard or hard+long sessions, or
   - a hard regression effect ≥ that, or
   - a hard+long regression effect ≥ that, provided the pooled hard response is not on the wrong side.

   A no-direction marker is supporting if both methods show ≥ `dependableMinStdEffect` for the same session type.
5. **Too noisy**: everything else.

**Easy-run HR at matched speed** has its own test.

- Take `easyRun.windowMin`-minute windows from easy runs.
- Fit HR = a + b·speed + c·minutes-in + d·first-window + e·°C + f·humidity + g·years, using only windows from runs ≥ `cleanAfterDays` after any demanding session, within the middle 90% of speeds from the last 365 days.
- Each run's residual is binned by days since the last demanding session (1, 2, 3–4, 5+). Noise = SD of residuals in the reference runs.
- It is **dependable** if any bin with ≥ 5 runs has an effect ≥ `dependableMinStdEffect` × noise with an interval excluding zero.

## 8. Recovery gaps

For each demanding type with ≥ `recovery.minSessionsForPersonal` sessions, easy days needed = the largest k (1…) at which any dependable marker is still out of range:

- overnight markers: mean beyond SWC in the expected direction, with the interval excluding zero;
- easy-run HR: the bin mean beyond SWC, with its lower bound above zero.

The result is clipped to 1…`maxEasyDays`. Session types with fewer sessions use `defaultEasyDays`.

## 9. Today (`status.ts`)

**Flags.** For each dependable or supporting overnight marker:

z = (mean of the last `windowNights` values − baseline) × direction ÷ sd3.

- Caution at `amberZ`; back off at `redZ`.
- Easy-run HR uses the last easy run in `runLookbackDays`: residual ÷ noise against `runAmberZ` / `runRedZ`.

**Illness screen.** Latest wrist temperature ≥ `illnessTempC` above its 28-night median, with sleeping HR, breathing rate, resting HR or HRV in caution or worse.

**Recovery window.** Earliest hard day = last demanding session + its easy days + 1.

**Advice.** Only dependable markers change it; supporting markers out of range are listed as "watch". The first rule that matches decides:

1. illness → no hard training;
2. any red → easy today and push the next hard session back;
3. inside the recovery window → easy only, with the date;
4. two cautions → keep today easy or shorten;
5. one caution → train as planned, controlled;
6. otherwise → clear.

**Volume gate.** For each of the last two complete weeks, each dependable overnight marker's weekly mean must be within SWC of its baseline. If there is no dependable overnight marker, the gate fails ("nothing to gate on").

## 10. Plan tracking (`plan.ts`)

- **Past days:**
  - key or trial: done if that day's session was hard or hard+long; "moved a day" if a neighbouring day's was.
  - long: done if classified long, or ≥ 85% of the planned minutes.
  - easy: done if a run happened.
  - rest: done if no run.
- **Next 21 days:** each key or trial session is checked against the previous demanding session and its easy-day gap, and against today's earliest hard date.

## 11. Known limits

- The "long" rule is relative to the previous 90 days. After a jump in routine, for example from 35-minute runs to 60-minute run-walks, the new routine reads as "long" for some weeks. This is the main difference from the original one-off analysis, which used fixed training blocks.
- Dense workout HR exists only from about Aug 2025 in this export, so minutes-in-zone and sample TRIMP are missing before that.
- Many markers are tested at several lags. The two-method rule for "dependable" is the guard against chance findings; "supporting" is deliberately weaker.
- Easy-run HR needs GPS. Runs on a treadmill or without a route are not scored.
