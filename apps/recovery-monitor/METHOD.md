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

## 3. Sessions and classification (`sessions.ts`, `activity.ts`)

- Workouts less than `sessions.mergeGapMin` apart form one session.
- **Activity groups.** Every Apple workout type maps to a group: run, walk, cycle, swim, cardio (rowing, elliptical, stairs, skiing …), strength, intervals (HIIT, cross training, combat sports, climbing …), sport (team and racket sports, dance …), recovery (yoga, pilates, stretching, cool-downs) or other. A session's group is the training group with the most minutes. Recovery-only sessions never count as training; walk-only sessions count only when hard or long.
- **Personal anchors** (`anchors.ts`, config `anchors`) are re-estimated at every month end from trailing windows; each session uses the checkpoint of its own month. Every value carries its source, window, number of observations and a confidence (high, medium, low = estimated, default). Changes of more than `changePct` or `changeBpm` between checkpoints are listed with their date.
  - *Age and sex* from the export's `<Me>` element.
  - *HR max*: one candidate per session from watch workouts in the last `hrMaxDays` days: the highest 30-s mean of per-second HR, or the workout maximum when the workout average is at least `spikeAvgFrac` of it. Observed = the `hrMaxRank`-th highest. Against the age prior `tanakaA − tanakaB × age`: above prior + `priorHighBpm` → the 3rd-highest, flagged as a possible artefact; at or above prior − `priorLowBpm` → observed (high confidence when 3 candidates agree within `agreeBpm`); below → the prior, low ("estimated from age"). No age: observed, flagged. Nothing: `defaultHrMax`.
  - *Resting HR*: median of Apple's resting HR over `restDays` days (≥ `minRestValues`), else the median lowest sleeping HR + `restFromSleepBpm` (low), else `defaultRest`.
  - *Threshold HR (LTHR)* per sport (run, cycle; others use the run value, else cycling, else the run fallback). Estimates in the last `thresholdDays` days (else `thresholdFallbackDays`, one confidence step lower): `friel20Frac` × the best 20-min HR of a near-maximal effort (best 20 min ≥ `nearMaxFrac` × HR max, or rated ≥ `effortHard`), and the mean of the last 20 minutes of a continuous 30–60 min hard effort. The highest wins (high confidence if two agree within `agreeBpm`). Without per-second HR, the median of the averages of continuous 20–60 min hard workouts (low). None: `lthrFallbackFrac` × HR max (low). Cross-check with ratings (≥ `crossMinRated` sessions on a side): the 75th percentile HR of sessions rated ≤ 4 must be below the easy ceiling, the median of sessions rated ≥ 7 at least 0.95 × LTHR; otherwise flagged "disagrees with your ratings" and one step lower.
  - *Easy ceiling* = `easyCeilFrac` × LTHR.
  - *Critical speed*: OLS of distance on time over the best 3, 6 and 12 minutes of running in the window (valid when CS > 0 and D′ ≥ 0; medium when every point was rated hard or reached 0.95 × LTHR, else low); else the speed at LTHR from a heart-rate/speed fit over steady runs (low); else none. *Threshold power* the same from cycling power.
  - *Easy speed* per structure (steady; run and walk bouts of each run–walk pattern): the median over runs below the easy ceiling for `easyTimeFrac` of their HR seconds, last `easyDays` days (else `easyFallbackDays`), at least `easyMinSessions` runs.
  - *Zones* (`zones.ts`): Friel's percentages of LTHR (`zones.runPctLthr`, `zones.cyclePctLthr`); domains: easy below the easy ceiling, moderate to LTHR, hard at or above; speed domains at `speedEasyFrac` and `speedHardFrac` × critical speed.
- **Heart rate within a session**: dense samples (≥ 4 per minute) give TRIMP, minutes at or above the easy ceiling, 0.95 × LTHR and LTHR (all non-recovery workouts) and a per-workout heart-rate histogram (seconds at each bpm). Otherwise TRIMP comes from the workout average. TRIMP uses the resting and max HR of the session's month.
- **Session load** (`load.ts`, config `load`, `trimp`). TRIMP uses the Banister coefficients for your sex (`trimp.male`, `trimp.female`; `trimp.unknown` when not set) and the resting and max HR of the session's month. sRPE = effort × minutes over rated non-recovery parts. The factor converting sRPE to your TRIMP scale is the median TRIMP ÷ sRPE of rated endurance sessions with heart rate in the last `factorDays` days (≥ `factorMinSessions`), else of all such sessions in the export (low), else `factorDefault`. Load by group: endurance (run, cycle, swim, cardio, walk) with HR → TRIMP; strength → sRPE × factor (unrated: `assumedEffort` × minutes × factor, flagged); intervals, sport and other → the larger of TRIMP and sRPE × factor when rated, else TRIMP; no heart rate → sRPE × factor, or `assumedEffort` × minutes × factor; yoga, Pilates, stretching and cool-downs → 0. Walks always count in the totals and are training only with ≥ `walkTrainingModerateMin` moderate or hard minutes.
- **Daily load and personal band**: the day's load against your training days in the previous `bandDays` days (≥ `bandMinDays`, else all earlier training days): low below the 33rd percentile, mid, high from the 67th, very high from the 90th (`bandPct`); rest when 0. With too few training days the band is "unknown" and the day's session label stands in (hard → high, hard + long → very high, long or moderate → mid, easy → low).
- **Fitness and fatigue** (display): exponentially weighted daily load with time constants `fitnessTau` and `fatigueTau`, starting at 0. The 7-day total is kept as a plain sum. No ratio is computed or used.
- **Effort**: the workout effort score (1–10) Apple stores per workout; your own rating is used over Apple's estimate.
- **Typical length** = median minutes (and km, for distance activities) of the same group's sessions in the previous `typicalWindowDays` days (fallback: all earlier sessions of that group).
- **Hard** (any group), from the anchors of the session's month and sport:
  - *At threshold*: ≥ `classify.hardAtLtMin` minutes at or above LTHR, or at or above `zones.speedHardFrac` × critical speed (runs, smoothed speed); without dense HR, main-workout average ≥ LTHR for that long;
  - *Near threshold*: ≥ `hardNearLtMin` minutes at or above `hardNearLtFrac` × LTHR; without dense HR, main-workout average at that level for that long;
  - *Effort*: effort score ≥ `effortHard`, unless dense HR shows fewer than `effortContradictMin` minutes above the easy ceiling and neither threshold rule holds. Then the session is "hard (by your rating)": shown with its own label, `hardByRating`, and its class stays easy or long.
- **Long**: minutes ≥ `longRel` × typical (and ≥ `longMinMin`; not for walks), or km ≥ `longRel` × typical km (and ≥ the group's distance floor), or minutes ≥ the group's absolute limit (`longAbsMin` for runs, `longAbsMinByGroup` for others).
- **Classes**: hard + long → `hard+long`; hard → `hard`; long → `long`; otherwise `easy`. No heart rate and no effort → `nodata`. "Demanding" = hard, hard+long, long; when one day holds several, the most demanding one counts.
- **Which groups count toward recovery** (`analyze.ts`): the group with the most training minutes always counts. Each other group counts once its hard or long sessions move a dependable overnight marker over nights 1–2 (expected direction, 95% CI excluding zero, ≥ `supportingMinStdEffect` × noise, at least `tierMinSessions` sessions). Only clean days are tested: no counted demanding session of another group within `groupCleanDays` days either side, so a group is never credited with the main activity's effect. When a group is added, the evaluation runs again with it included, up to `maxGroupPasses` times, until nothing more is added; a group once added stays counted, and the reported tests always match the sessions' flags. If no marker is dependable, nothing can be measured, so every training group counts and recovery uses the research-default easy days. Sessions of groups that don't count are still classified, shown, added to training load and used for plan tracking.
- Run-group types other than Running (track and field, wheelchair run pace) add their own minutes and distance to a run session. Distances are read in km, m, mi, yd and ft; any other unit is treated as missing.

### 3a. Run structure (`runseries.ts`, `structure.ts`, `anchors.ts`)

- **Per-second series** per run (built once): speed from Apple's running-speed samples (≥ `performance.minSpeedSamples`), else the GPS route; heart rate and power held for up to `performance.gridGapSec` seconds; a `structure.smoothSec`-second rolling median of speed.
- **Personal walk/run split** (`structure.split`): pool the smoothed speeds of runs in the last `windowDays` days between `stopKmh` and `maxKmh`, histogram in `binKmh` bins smoothed over `smoothBins` bins. Peaks hold ≥ `minPeakShare` of the seconds within their smoothing window. The walking peak is the highest peak below `walkPeakMaxKmh` that has a running peak at least `minPeakRatio` × faster; the split is the lowest point between them, accepted in [`minKmh`, `maxSplitKmh`] (confidence high from `highSec` seconds, else medium). With one peak only, the split is min(`fallbackKmh`, `unimodalFrac` × that peak), clamped (confidence low, `unimodal-guard`), so a slow jogger's running is not called walking. No data: `fallbackKmh` (default).
- **Stops** are seconds below `split.stopKmh`: neither moving time nor bouts, and they never break a bout. Moving pace includes walking.
- **Bouts**: the watch's interval steps first (≥ `minSteps` steps; a step is work when ≥ `minBoutSpeedRatio` × its neighbours' median speed, or, without speed, when its HR is above theirs), used when they give a pattern; otherwise seconds at or above the split are work and between the stop speed and the split recovery. Bouts shorter than `minBoutSec` join their neighbours.
- **Intermittent** = ≥ `minWorkBouts` work bouts and ≥ `minRecBouts` recoveries, at least `minWorkBouts` of the work bouts within ±`regularTol` of the middle work-bout median, CV of the middle work-bout durations ≤ `maxWorkCv`, and (speed bouts) median work speed ≥ `minBoutSpeedRatio` × median recovery speed. "Middle" drops the first and last bout when there are ≥ 5. If the median work bout is easy it is a **run–walk a:b** (work and recovery minutes rounded to `roundMin`), else **intervals** short (< `shortMaxMin`), medium or long (> `longMinMin`), with walk or jog recoveries. Until threshold anchors exist (Phase 2), a work bout is easy below `interimEasyHrFrac` × HR max.
- **Continuous**, on the run's core (leading and trailing walking left out): shorter than `minSteadyMin` moving minutes → variable; speed trend from first to last third beyond ±`progressivePct`% → progressive; CV of `steadyBinSec`-second mean speeds ≤ `steadyCv` → steady; otherwise variable. No speed and no usable steps → unknown.
- Records need every second of efforts ≥ `sustainedFromM` at or above max(split, `recordMinKmh`). Run comparisons (`performance.latest`) use only runs of the same structure (each run–walk pattern separately).

### 3b. Session label and like-for-like comparison (`taxonomy.ts`, `compare.ts`)

**Label = sport / structure / intensity / duration**, e.g. `Run / Run–walk 4:1 / Easy / Normal`, `Strength / Traditional strength / sRPE high / —`.

- *Structure*: runs from §3a; rides from cycling power (work at `taxonomy.cyclePowerFrac` × threshold power; without power or threshold power: unknown); walks, swims and cardio: unknown (no per-second speed is read for them); strength, intervals, sports and other: the Apple workout type, and HIIT or sport sessions whose heart rate rises above `hrOscFrac` × LTHR at least `hrOscReps` times, falling more than `hrOscDropBpm` between rises, are `intervals (HR)`. A continuous run within ±`raceTolPct`% of a standard distance (`raceDistancesM`) at a mean HR of `raceHrFrac` × LTHR or more is a race (journal race days too).
- *Intensity* basis, first available: per-second HR (minutes in the easy, moderate and hard domains of the part's sport); per-second speed (or cycling power) domains; the main workout's average HR; the effort score (≤ `effortScale.easyMax` easy, ≥ `hardMin` hard). Hard = the hard rules of §3; "hard (by your rating)" when effort was contradicted; moderate when ≥ `moderateMin` minutes are moderate or hard, or the structure is intervals or a race; otherwise easy. Strength (and sports and other sessions not at threshold): sRPE = effort × minutes against your own sessions of the same Apple type in the last `srpeDays` days (≥ `srpeMinRated`): easy ≤ P40, hard ≥ P80 (`srpePct`), else the absolute scale; unrated sessions are "unrated". Heart rate is never used for strength.
- *Duration* against the median minutes of the same sport **and structure family** over the last `classify.typicalWindowDays` days (≥ `typicalMinSessions`; else the same sport, else all earlier sessions of the sport): long at ≥ `longRel` × typical and ≥ `longMinMin`, or the sport's absolute floor, or by distance; short at ≤ `shortRel` × typical. Strength has no duration word.
- The legacy class is derived from the label (hard + long → hard+long, hard → hard, long → long, otherwise easy; "hard by your rating" counts as easy).

**Comparison** (`compare`): every training session of the last `l3Days` days is compared with earlier sessions of the same sport and structure family only, never across families. L1: same pattern (run–walk 4:1, intervals medium, Apple type…), same intensity, minutes within ±`durationTol`, last `l1Days` days; L2: L1 without the length rule; L3: the family, any pattern or intensity, last `l3Days` days. Each level needs `minPeers`; otherwise "no comparable sessions yet". Metrics: continuous runs — pace, heart rate (at this run's speed with the family's easy-run speed slope when there is one), efficiency, decoupling (steady only); run–walks and intervals — run-bout pace, work-bout heart rate, heart-rate drop in recoveries; other sessions — minutes, sRPE, average heart rate.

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

**Easy-run HR at matched speed** (`easyrun.ts`) is compared like for like.

- **Unit** (easy session, dense HR, speed): a steady run gives the mean HR and speed of its moving seconds from minute `easyRun.skipMin` on, within its core; a run–walk gives the mean HR and speed over its run bouts, the first left out. Each run–walk pattern is its own family. Other structures give no reading. A unit needs ≥ `minUnitMin` minutes.
- **Reference**: earlier units of the same family in the last `refDays` days that were ≥ `refMinDaysAfter` days after a high or very-high load day; if fewer than `minRef`, `refFallbackDays`; still fewer: no reading.
- **Model**: OLS HR = α + β·speed + γ·°C on the reference (without γ when the run or any reference has no temperature). β is kept within its `slopeCi` range from all units of the family in the previous 365 days (≥ `minSlopeRuns`), else within `betaPrior`; when clamped, α and γ are refitted with β fixed. No calendar trend term.
- **Reading** = HR − expected; noise = max(`minNoise`, SD of the reference residuals); z = reading ÷ noise. Every run is scored only from earlier runs.
- Readings are binned by days since the last demanding session (1, 2, 3–4, 5+); `noiseSd` is the SD of readings ≥ `cleanAfterDays` after one. It is **dependable** if any bin with ≥ 5 runs has an effect ≥ `dependableMinStdEffect` × noise with an interval excluding zero (from at least 15 readings).

## 8. Recovery gaps

For each demanding type with ≥ `recovery.minSessionsForPersonal` sessions, easy days needed = the largest k (1…) at which any dependable marker is still out of range:

- overnight markers: mean beyond SWC in the expected direction, with the interval excluding zero;
- easy-run HR: the bin mean beyond SWC, with its lower bound above zero.

The result is clipped to 1…`maxEasyDays`. Session types with fewer sessions use `defaultEasyDays`, and so does every type when no marker is dependable (there is nothing to measure recovery with).

## 9. Today (`status.ts`)

**Flags.** For each dependable or supporting overnight marker:

z = (mean of the last `windowNights` values − baseline) × direction ÷ sd3.

- Caution at `amberZ`; back off at `redZ`.
- Easy-run HR uses the latest reading in `runLookbackDays` (its z). It is amber at `runAmberZ` at most, never red, and it is *corroborated* only when a dependable or supporting overnight marker is at `runCorroborateZ` or more; otherwise it is noted, not acted on.

**Illness screen.** Latest wrist temperature ≥ `illnessTempC` above its 28-night median, with sleeping HR, breathing rate, resting HR or HRV in caution or worse.

**Recovery window.** Each demanding session sets an earliest hard day = its day + its easy days + 1; the latest of these binds, so an earlier hard+long session can outlast a later long one.

**Advice** (`decideStatus`, a pure function). Only dependable markers can make the day red; supporting markers out of range are listed as "watch". The first rule that matches decides:

1. illness → no hard training;
2. **red** when ≥ 2 dependable overnight markers are at `redZ` or more, or one is at `redZ` today and was yesterday too;
3. **amber** inside the recovery window (with the date); or when dependable overnight markers are at `amberZ` or more (a single red-level reading that did not repeat counts here); or when the easy-run reading is at `runAmberZ` or more *and* an overnight marker is at `runCorroborateZ` or more;
4. no dependable marker with a reading in the last `windowNights` nights → no readiness call ("go by how you feel"). The easy-run reading does not count as a reading here: it cannot decide alone;
5. otherwise → clear.

Every status lists the markers used with their z-scores and a confidence line ("Your markers explain little of night-to-night variation; treat this as a nudge.").

**Volume gate.** For each of the last two complete weeks, each dependable overnight marker's weekly mean must be within SWC of its baseline. If there is no dependable overnight marker, the gate fails ("nothing to gate on").

## 10. Plan tracking (`plan.ts`)

`trackPlan(plan, sessions, gaps, status, today)` is a pure function: **today is an input**. The app passes the device's local date; the command line passes the export's last day. Same plan, data and date ⇒ same result.

- Each plan day has a `kind`, an optional `activity` (a group, `any`, or an exact Apple workout type; default: strength days → strength, rest → none, others → any training) and optional `targets`: minutes, km, hr (average), hrCap (peak), hrZone (share of time in a range, from the heart-rate histogram), pace or speedKmh (median moving speed), fastMinutes, effort, load (TRIMP). Ranges are [low, high] with null for no limit.
- **State of each day**:
  - after today → upcoming;
  - today, or on/before today but after the export's last day → today / **awaiting data** (flagged: load a newer export);
  - covered by the export: matching workouts found → **done** if every checkable target is met, **off target** otherwise; none found → **missed** (key/trial days done a day early or late → moved a day). Key and trial days also need a hard session. Rest days are done when no training is recorded.
- **Next 21 days from today**: key and trial days are checked against the last demanding session and its easy-day gap, and against the earliest hard date.

## 11. Known limits

- The "long" rule is relative to the previous 90 days. After a jump in routine, for example from 35-minute runs to 60-minute run-walks, the new routine reads as "long" for some weeks. This is the main difference from the original one-off analysis, which used fixed training blocks.
- Dense workout HR exists only from about Aug 2025 in this export, so minutes-in-zone and sample TRIMP are missing before that.
- Many markers are tested at several lags. The two-method rule for "dependable" is the guard against chance findings; "supporting" is deliberately weaker.
- Easy-run HR needs per-second heart rate and speed (Apple's speed samples or GPS). Progressive, variable and interval runs are not scored, and a family with fewer than `easyRun.minRef` earlier runs in 180 days gives no reading.
- HR max is one value for every activity; LTHR is learned for running and cycling, and other sports use the running value (else cycling, else 0.88 × HR max).
- Heart-rate TRIMP under-rates strength work (about 0.4 per minute against about 1.2 for runs in one export). A session with no heart rate adds no load, and gaps over 30 s between samples are not counted.
- The activity test uses one method (the pooled response) at the "supporting" effect size, with no correction for testing several markers.
