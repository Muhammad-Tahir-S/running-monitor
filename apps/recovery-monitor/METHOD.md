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
- **Possible illness.** A night is flagged when wrist temperature is ≥ `illnessTempC` above its prior 28-night median and sleeping HR or breathing rate (from the watch or another overnight device; the same markers as the live screen) is ≥ `illnessOtherSd` robust SDs (MAD-based) above its own. The flagged night plus `illnessPadDays` after it are excluded from baselines.
- **Analysis span** starts at the first night with watch sleep data. Sessions before it are counted, then left out.

## 3. Sessions and classification (`sessions.ts`, `activity.ts`)

- Workouts less than `sessions.mergeGapMin` apart form one session.
- **Activity groups.** Every Apple workout type maps to a group: run, walk, cycle, swim, cardio (rowing, elliptical, stairs, skiing …), strength, intervals (HIIT, cross training, combat sports, climbing …), sport (team and racket sports, dance …), recovery (yoga, pilates, stretching, cool-downs) or other. A session's group is the training group with the most minutes. Recovery-only sessions never count as training; walk-only sessions count only when hard or long.
- **Personal anchors** (`anchors.ts`, config `anchors`) are re-estimated at every month end from trailing windows; each session uses the latest checkpoint dated strictly before it (point-in-time: a session never sees data from its own month or later). Before the first month end has passed, sessions use a priors checkpoint dated the day before the data (age prior, defaults). Run structures used to build the anchors use the walk/run split as of the previous month end. The validator applies the same rule (`checkpointIndexBefore`). Every value carries its source, window, number of observations and a confidence (high, medium, low = estimated, default). Changes of more than `changePct` or `changeBpm` between checkpoints are listed with their date.
  - *Age and sex* from the export's `<Me>` element.
  - *HR max*: one candidate per session from watch workouts in the last `hrMaxDays` days: the highest 30-s mean of per-second HR, or the workout maximum when the workout average is at least `spikeAvgFrac` of it. Observed = the `hrMaxRank`-th highest. Against the age prior `tanakaA − tanakaB × age`: above prior + `priorHighBpm` → the 3rd-highest, flagged as a possible artefact; at or above prior − `priorLowBpm` → observed (high confidence when 3 candidates agree within `agreeBpm`); below → the prior, low ("estimated from age"). No age: observed, flagged. Nothing: `defaultHrMax`.
  - *Resting HR*: median of Apple's resting HR over `restDays` days (≥ `minRestValues`), else the median lowest sleeping HR + `restFromSleepBpm` (low), else `defaultRest`.
  - *Threshold HR (LTHR)* per sport (run, cycle; others use the run value, else cycling, else the run fallback). Estimates in the last `thresholdDays` days (else `thresholdFallbackDays`, one confidence step lower): `friel20Frac` × the best 20-min HR of a near-maximal effort (best 20 min ≥ `nearMaxFrac` × HR max, or rated ≥ `effortHard`), and the mean of the last 20 minutes of a continuous 30–60 min hard effort. The highest wins (high confidence if two agree within `agreeBpm`). Without per-second HR, the median of the averages of continuous 20–60 min hard workouts (low). None: `lthrFallbackFrac` × HR max (low). Cross-check with ratings (≥ `crossMinRated` sessions on a side): the 75th percentile HR of sessions rated ≤ 4 must be below the easy ceiling, the median of sessions rated ≥ 7 at least 0.95 × LTHR; otherwise flagged "disagrees with your ratings" and one step lower.
  - *Easy ceiling* = `easyCeilFrac` × LTHR.
  - *Critical speed*: OLS of distance on time over the best 3, 6 and 12 minutes of running in the window (valid when CS > 0 and D′ ≥ 0; medium when every point was rated hard or reached 0.95 × LTHR, else low); else the speed at LTHR from a heart-rate/speed fit over steady runs (low); else none. *Threshold power* the same from cycling power.
  - *Easy speed* per structure (steady; run and walk bouts of each run–walk pattern): the median over runs below the easy ceiling for `easyTimeFrac` of their HR seconds, last `easyDays` days (else `easyFallbackDays`), at least `easyMinSessions` runs.
  - *Zones* (`zones.ts`): Friel's percentages of LTHR (`zones.runPctLthr`, `zones.cyclePctLthr`); domains: easy below the easy ceiling, moderate to LTHR, hard at or above; speed domains at `speedEasyFrac` and `speedHardFrac` × critical speed.
- **Heart rate within a session**: dense samples (≥ 4 per minute) give TRIMP, minutes at or above the easy ceiling, 0.95 × LTHR and LTHR (all non-recovery workouts) and a per-workout heart-rate histogram (seconds at each bpm). Otherwise TRIMP comes from the workout average. TRIMP uses the resting and max HR of the session's month.
- **Session load** (`load.ts`, config `load`, `trimp`). TRIMP uses the Banister coefficients for your sex (`trimp.male`, `trimp.female`; `trimp.unknown` when not set) and the resting and max HR of the session's month. sRPE = effort × minutes over rated non-recovery parts. The factor converting sRPE to your TRIMP scale is the median TRIMP ÷ sRPE of rated endurance sessions with heart rate in the last `factorDays` days (≥ `factorMinSessions`), else of all such earlier sessions (low; never sessions after the day), else `factorDefault`. Load by group: endurance (run, cycle, swim, cardio, walk) with HR → TRIMP; strength → sRPE × factor (unrated: `assumedEffort` × minutes × factor, flagged); intervals, sport and other → the larger of TRIMP and sRPE × factor when rated, else TRIMP; no heart rate → sRPE × factor, or `assumedEffort` × minutes × factor; yoga, Pilates, stretching and cool-downs → 0. Walks always count in the totals and are training only with ≥ `walkTrainingModerateMin` moderate or hard minutes.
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

- **Per-second series** per run (built once): speed from Apple's running-speed samples (≥ `performance.minSpeedSamples`, with a median spacing of at most `maxSpeedSampleGapSec` when the run also has a route: some workouts carry one sample every ~5 minutes), else the GPS route; heart rate and power held for up to `performance.gridGapSec` seconds; a `structure.smoothSec`-second rolling median of speed.
- **Personal walk/run split** (`structure.split`): pool the smoothed speeds of runs in the last `windowDays` days between `stopKmh` and `maxKmh`, histogram in `binKmh` bins smoothed over `smoothBins` bins. Peaks hold ≥ `minPeakShare` of the seconds within their smoothing window. Running is the dominant gait in a run, so the tallest peak is the running speed and the walking peak is the tallest peak at least `minPeakRatio` × slower (and below `walkPeakMaxKmh`); when no such peak exists and the tallest peak is below `walkDominantMaxKmh` (walking dominates, as in 1:4 run–walks), it is the walking peak and the running peak is the tallest one at least `minPeakRatio` × faster; the split is the lowest point between them, accepted in [`minKmh`, `maxSplitKmh`] (confidence high from `highSec` seconds, else medium). With one peak only, the split is min(`fallbackKmh`, `unimodalFrac` × that peak), clamped (confidence low, `unimodal-guard`), so a slow jogger's running is not called walking. No data: `fallbackKmh` (default).
- **Stops** are seconds below `split.stopKmh`: neither moving time nor bouts, and they never break a bout. **Moving time** includes walking. **Running seconds** are moving seconds whose smoothed speed is at or above your walk/run split; a run's pace, heart rate, power, efficiency, steadiness and decoupling are over its running seconds (with fewer than `performance.minRunningSec`, over its moving seconds), so a walk break inside a steady run does not dilute them. Moving pace (walks included) is reported beside it. The easy-run unit of a steady run uses running seconds too.
- **Bouts**: the watch's interval steps first (≥ `minSteps` steps; a step is work when ≥ `minBoutSpeedRatio` × its neighbours' median speed, or, without speed, when its HR is above theirs), used when they give a pattern; otherwise seconds at or above the split are work and between the stop speed and the split recovery. Bouts shorter than `minBoutSec` join their neighbours.
- **Intermittent** = ≥ `minWorkBouts` work bouts and ≥ `minRecBouts` recoveries, at least `minWorkBouts` of the work bouts within ±`regularTol` of the middle work-bout median (the first and last work bout also count when they are longer by at most `edgeExtraMaxMin` minutes: a warm-up or cool-down at running speed merges into them), CV of the middle work-bout durations ≤ `maxWorkCv`, and (speed bouts) median work speed ≥ `minBoutSpeedRatio` × median recovery speed. "Middle" drops the first and last bout when there are ≥ 5. If the median work bout is easy it is a **run–walk a:b** (work and recovery minutes rounded to `roundMin`), else **intervals** short (< `shortMaxMin`), medium or long (> `longMinMin`), with walk or jog recoveries. Until threshold anchors exist (Phase 2), a work bout is easy below `interimEasyHrFrac` × HR max.
- **Continuous**, on the run's core (leading and trailing walking left out) and its running seconds (walk breaks and stops inside it left out): speed on fewer than `minSpeedCover` of its seconds → unknown; shorter than `minSteadyMin` moving minutes → variable; speed trend from the first to the last third of the run after its first `warmupMin` minutes (at most a quarter of it) beyond ±`progressivePct`%, with the middle third between them (± `monotoneTolPct`%) → progressive; CV of `steadyBinSec`-second mean speeds ≤ `steadyCv` → steady; otherwise variable. No speed and no usable steps → unknown.
- Records need every second of efforts ≥ `sustainedFromM` at or above max(split, `recordMinKmh`). **Artefacts** (`artefacts.ts`, `performance.artefact`): records, best windows, peak speed and critical speed use a cleaned copy of the speed and power. A speed sample is rejected when it needs more than `maxAccelMs2` from the last accepted sample (unless the new level holds `acceptAfterSec`), when it is above your personal ceiling (`ceilingMult` × the `ceilingRank`-th best 400 m–1 km speed of your earlier runs, from at least `ceilingMinRuns` runs, GPS not contradicting it; otherwise `defaultCeilingKmh`), or when it is more than `gpsMaxRatio` × and `gpsMinDiffKmh` above the route's fastest speed within ±`gpsWinSec`/2; a span rejected as implausible (ceiling, acceleration) grows over neighbours that are still `excursionRatio` × and `excursionMinDiffKmh` above the median of the kept samples within `excursionContextSec`, at most `excursionMaxSec` each side. Rejected seconds are gaps, so no effort spans them; running power is dropped on them and above `powerCeilMult` × your 2nd-best 5-minute power of earlier runs. Across distances, a record may not imply more than `consistencyRatio` × the speed of the next longer distance's record (an inconsistent candidate gives way to the next best). The analysis counts the runs and seconds rejected by reason, and the inconsistent candidates skipped (`performance.artefacts`). Run comparisons (`performance.latest`) use only runs of the same structure (each run–walk pattern separately).
- **Performance › Compare** (`runcompare.ts`): one run against earlier runs with the same peer levels as the comparisons (L1 same family, pattern and intensity within ±`compare.durationTol` of its minutes; L2 any length; L3 the same family), in a window chosen from `compare.windowDays` (default `l1Days`); each run uses its own label. For each metric (pace and speed, heart rate, efficiency, power per beat, decoupling size, power, cadence from speed and stride, stride, ground contact, vertical bounce, and the recovery heart-rate drop for run–walks and intervals; run-bout values for run–walks and intervals): the peers' median, the run's percentile among them (share lower, ties half) and, where the metric has a better direction, the share it beats.

### 3b. Session label and like-for-like comparison (`taxonomy.ts`, `compare.ts`)

**Label = sport / structure / intensity / duration**, e.g. `Run / Run–walk 4:1 / Easy / Normal`, `Strength / Traditional strength / sRPE high / —`.

- *Structure*: runs from §3a; rides from cycling power (work at `taxonomy.cyclePowerFrac` × threshold power; without power or threshold power: unknown); walks, swims and cardio: unknown (no per-second speed is read for them); strength, intervals, sports and other: the Apple workout type, and HIIT or sport sessions whose heart rate rises above `hrOscFrac` × LTHR at least `hrOscReps` times, falling more than `hrOscDropBpm` between rises, are `intervals (HR)`. A continuous run within ±`raceTolPct`% of a standard distance (`raceDistancesM`) at a mean HR of `raceHrFrac` × LTHR or more is a race (journal race days too).
- *Intensity* basis, first available: per-second HR (minutes in the easy, moderate and hard domains of the part's sport); per-second speed (or cycling power) domains; the main workout's average HR; the effort score (≤ `effortScale.easyMax` easy, ≥ `hardMin` hard). Hard = the hard rules of §3; "hard (by your rating)" when effort was contradicted; moderate when ≥ `moderateMin` minutes are moderate or hard, or the structure is intervals or a race; otherwise easy. Strength (and sports and other sessions not at threshold): sRPE = effort × minutes against your own sessions of the same Apple type in the last `srpeDays` days (≥ `srpeMinRated`): easy ≤ P40, hard ≥ P80 (`srpePct`), else the absolute scale; unrated sessions are "unrated". Heart rate is never used for strength.
- *Duration*: long at ≥ `longRel` × the median minutes of the same **sport** over the last `classify.typicalWindowDays` days (≥ `typicalMinSessions`, else all earlier sessions of the sport) and ≥ `longMinMin`, or the sport's absolute floor, or by distance (a family-level typical made a 46-minute easy run "long" for someone who runs 40–60 minutes but whose few progressive runs were 30); short at ≤ `shortRel` × the median of the same sport **and structure family** (else the sport). Strength has no duration word.
- *Run workouts inside one session* (a warm-up, the main set, strides) each get their own label too (`partLabels`): their own structure, intensity (dense HR of that workout, else its speed, else its average HR; hard by the same at- and near-threshold minutes) and duration. The session label (and its load and class) is unchanged; run views, trends and comparisons of a run use its own label.
- The legacy class is derived from the label (hard + long → hard+long, hard → hard, long → long, otherwise easy; "hard by your rating" counts as easy).

**Comparison** (`compare`): every training session of the last `l3Days` days is compared with earlier sessions of the same sport and structure family only, never across families. L1: same pattern (run–walk 4:1, intervals medium, Apple type…), same intensity, minutes within ±`durationTol`, last `l1Days` days; L2: L1 without the length rule; L3: the family, any pattern or intensity, last `l3Days` days. Each level needs `minPeers`; otherwise "no comparable sessions yet". Metrics: continuous runs — pace, heart rate (at this run's speed with the family's easy-run speed slope when there is one), efficiency, decoupling (steady only); run–walks and intervals — run-bout pace, work-bout heart rate, heart-rate drop in recoveries; other sessions — minutes, sRPE, average heart rate.

## 4. Nights and daily values (`nights.ts`)

- Watch sleep records less than `nights.sessionGapMin` apart form one sleep session. It counts as a night if its midpoint falls between 20:00 and 12:00, and it is keyed to the local day you woke up.
- **Sleeping HR** = mean of instantaneous watch HR samples inside *asleep* intervals, excluding samples during a workout or in the 15 min after one. It needs ≥ `minHrSamples` samples and ≥ `minAsleepH` hours asleep.
- **Lowest sleeping HR** = the lowest mean of 5 consecutive samples.
- **Breathing rate** = median of the night's watch readings (≥ 5). Blood oxygen = median (≥ 3).
- **HRV** = mean of ln(SDNN) and mean of ln(RMSSD) over the night's readings.
- Wrist temperature and breathing disturbances are assigned by end day. Apple resting HR and walking HR are daily.

### 4a. Menstrual cycle (`cycle.ts`, config `cycle`)

- Flow days: every `MenstrualFlow` record except "none" and "unspecified". A period starts on a flow day with no flow in the previous `minGapDays` days; a cycle runs to the day before the next start (the open last cycle is projected to the median length; from the projected start + `lateGraceDays` with no flow logged, the phase is "unknown", so a late period or stopped logging never stays "luteal").
- Phases: menses (flow days), luteal (the `lutealDays` days before the next start), follicular (otherwise); cycles shorter than `minLen` or longer than `maxLen` give "unknown". Used only with at least `minCycles` complete cycles in the last 180 days.
- Use: the possible-illness screen (cleaning and status) compares wrist temperature with the median of the same phase over the previous `refCycles` cycles (at least 5 nights; otherwise the 28-night median, so the very first cycle has no phase reference). Charts shade luteal days. Baselines are not adjusted.

### 4b. Other devices

Sleeping HR, its floor and breathing rate from non-watch sources (a ring, a strap) are computed separately as `night_hr_ext`, `night_hr_low_ext` and `night_resp_ext`, only on nights without the watch's own value, and are qualified as separate markers. They are never mixed with watch values. Wrist temperature and the illness screen use the watch only.

## 5. Baselines and the normal range (`evaluate.ts`, config `recency`)

- **Load bands** come first (§3, `load.ts`): each day's load from the activities that count, as a percentile of your own training days. "High-load day" below means a high or very-high band day.
- **Baseline** for day d = the exponentially weighted mean of prior nights in [d − `baselineLookbackDays`, d) with weight 0.5^((d − night)/`baselineHalfLifeDays`), leaving out excluded nights and nights `baselineExcludeAfterHigh` (1–2) after a high-load day (daily markers: days 0–2). It needs `baselineMinNights` nights; otherwise there is no baseline ("building baseline").
- **Normal range** as of day t: deviations (value − baseline) on clean nights — no high-load day in the previous `noiseCleanAfterHighDays` — over the last `noiseWindowDays` days. Fewer than `noiseMinCleanNights`: all history, marked `noiseScope: all-history`. Noise SD = their SD; smallest worthwhile change (SWC) = 0.5 × noise SD; sd3 = SD of the 3-night statistic built exactly as the status reads it (the mean of three consecutive clean nights against the baseline before the first of them). The status uses the range as of the last day; historical readings use the range as of their own day. Qualification standardises with the all-history SD.

## 6. Which markers work for you (`qualifyMarker`, config `qualify`)

For every marker with an expected direction (`dir` in `markers.ts`; markers without one are context only):

1. **All history**: OLS of the marker on load at lags 1 and 2 (daily markers: 0 and 1), where load is the day's counted load in units of your high-load cut (the 67th percentile of all your counted training days), with fixed effects for `evaluation.dlBlockDays`-day blocks and Newey–West errors (lag `dlHacLag`). The response β12 = the sum of the two lags, its SE from their covariance. Condition: β12 in the expected direction with a 95% CI excluding zero.
2. **Event contrast**: the mean deviation over nights 1–2 after high-load days minus the same after low and rest days, in all-history SD units. (Deviation at night k after day e = value(e + k) − baseline(e + 1); daily markers use days 0–1 and baseline(e).)
3. **Time split** at the day where the high-load days with data reach half: earlier and later halves, each with its own contrast and its own regression.
4. **Tier** (first match): *unvalidated* (`insufficient`) when coverage is below `evaluation.tierMinCoverage` or a half has fewer than `minHighPerHalf` high-load days; *not usable for you* (shown as too noisy) when either half's regression goes the wrong way with a CI excluding zero; *dependable* when the all-history condition holds and both halves reach `minStdEffect` in the expected direction; *supporting* when the all-history condition holds and one half falls short; otherwise *too noisy*.
5. **Out-of-sample R²**: deviations regressed on the two lagged loads in the earlier half, scored on the later half. It feeds the status's confidence line.

**Easy-run HR at matched speed** (`easyrun.ts`) is compared like for like.

- **Unit** (easy session, dense HR, speed): a steady run gives the mean HR and speed of its running seconds from minute `easyRun.skipMin` on, within its core; a run–walk gives the mean HR and speed over its run bouts, the first left out. Each run–walk pattern is its own family. Other structures give no reading. A unit needs ≥ `minUnitMin` minutes.
- **Reference**: earlier units of the same family in the last `refDays` days that were ≥ `refMinDaysAfter` days after a high or very-high load day; if fewer than `minRef`, `refFallbackDays`; still fewer: no reading.
- **Model**: OLS HR = α + β·speed + γ·°C on the reference (without γ when the run or any reference has no temperature). β is kept within its `slopeCi` range from all units of the family in the previous 365 days (≥ `minSlopeRuns`), else within `betaPrior`; when clamped, α and γ are refitted with β fixed. No calendar trend term.
- **Reading** = HR − expected; noise = max(`minNoise`, the prediction error s·√(1 + x₀ᵀ(XᵀX)⁻¹x₀)) with s² = RSS / (n − p) over the fitted parameters (a clamped slope is held fixed); the t statistic reading ÷ noise is mapped to the normal z with the same tail probability for n − p degrees of freedom, so P(z ≥ `runAmberZ`) on runs with no real change is the nominal rate however few reference runs there are. Every run is scored only from earlier runs.
- Readings are binned by days since the last high-load day (1, 2, 3–4, 5+); `noiseSd` is the SD of readings ≥ `cleanAfterDays` after one. Qualification compares the z of readings 1–2 days after a high-load day with readings 3+ days after (bootstrap CI of the difference), with the same split and tiers as above. It can raise amber only (§9).


## 7. Recency: what counts more recently, and why (config `recency`; review R4)

| Quantity | Recency | Config |
|---|---|---|
| Baseline level of each marker | 10-day half-life over prior nights, nights 1–2 after high-load days left out, ≥ 5 nights | `recency.baselineHalfLifeDays`, `baselineMinNights`, `baselineExcludeAfterHigh` |
| Normal range (noise SD, SWC, 3-night SD) | rolling 90 days of clean nights (≥ 20), else all history, marked | `recency.noiseWindowDays`, `noiseMinCleanNights` |
| Response to load (slope, recovery nights per band) | 365-day half-life, never shorter than 180; 120 when the change check fires; effective n ≥ 8, shrunk to the research default | `recency.responseHalfLifeDays`, `responseMinHalfLifeDays`, `responseFastHalfLifeDays`, `responseMinEffN`, `shrinkPriorN` |
| Which markers are dependable | all history plus the time split (§6) | `qualify.*` |
| HRmax | 24 months, 2nd-highest validated peak, age prior | `anchors.hrMaxDays` |
| Resting HR | median of the last 60 days | `anchors.restDays` |
| LTHR, critical speed, threshold power | best qualifying efforts of the last 180 days, else 365 with lower confidence | `anchors.thresholdDays`, `thresholdFallbackDays` |
| Easy ceiling, easy speed per structure | last 90 days (180 with fewer than 6 sessions) | `anchors.easyDays`, `easyFallbackDays`, `easyMinSessions` |
| Easy-run reference (like-for-like peers) | last 90 days (180 fallback), no trend term | `easyRun.refDays`, `refFallbackDays` |
| Typical duration | last 90 days | `classify.typicalWindowDays` |
| Load bands | last 90 days of training days | `load.bandDays` |
| Strength sRPE-to-TRIMP factor | last 180 days, ≥ 10 rated sessions | `load.factorDays`, `factorMinSessions` |

- **Weights** for responses: an event (or regression row) on day e gets 0.5^((asOf − e)/H). Weighted regressions scale rows by √w; weighted means are Σw·x/Σw; effective n is Kish's (Σw)²/Σw².
- **Change check** (`recency.changeCheck`), for dependable and supporting markers: the nights 1–2 contrast of the last `recentDays` days against earlier data (weights 1), with a `blockDays`-day moving-block bootstrap CI of the difference (`reps`, seeded per marker and day). It runs only when the earlier side spans at least `minEarlierDays` days (shorter earlier data, with baselines and load bands still forming, made it fire on a constant response in the validator). It fires when the CI excludes zero and |difference| ≥ `minStdDiff` × the all-history SD, as of the last day and as of `stepDays` earlier (two consecutive weekly checks). Then that marker's response uses `responseFastHalfLifeDays`, and the screen says so. It never changes qualification.
- **Breaks** (`breaks.ts`, `recency.reset`): a change of the most-used watch hardware between months (`onDeviceChange`), a gap of more than `gapDays` days without sleeping HR and breathing rate, or a change of resting or max HR of more than `anchorChangeFrac` between monthly checkpoints that both have at least medium confidence and that still holds `anchorChangeConfirm` checkpoints later (dated when confirmed). Responses use data from the latest break on; before it, data only gives the prior.

Why the response to load is not more recent: in the review's rolling-origin test every faster-forgetting scheme predicted next-night sleeping HR worse (RMSE 2.398 all history, 2.404 with a 365-day half-life, 2.430 with 60 days), the response per unit of load did not change over 18 months, and nightly markers are noisy. Recency enters through the slow 365-day weighting, the change check and the resets. `npm run validate` re-runs that comparison on any export.

## 8. Recovery days (`recovery.ts`, config `recovery`)

For each load band (mid, high, very high) and each counted activity with such days (the main activity always):

- **Events**: days of that band whose load is at least `qualify.groupShare` from that activity, not excluded, on or after the latest break.
- **Personal estimate**: for each dependable overnight marker and morning k = 1…`evaluation.kMax` (night k for nightly markers, day k for daily ones), the weighted mean deviation across the events with **no other mid, high or very-high day between the event and that morning** (so the next session's response is not read as slow recovery); the last k whose mean is beyond SWC in the expected direction with a 95% CI (`recovery.ciZ`) excluding zero and an effective n of at least `recency.responseMinEffN` (0 if none; not estimable without a dependable marker). The effective n reported is that of the marker that sets it, each marker with its own half-life.
- **Reported easy days**: the research default (`defaultEasyDays`: mid 1, high 2, very high 3; strength `strengthEasyDays`, the 48-hour spacing rule) when the estimate is missing or the effective n is below `recency.responseMinEffN`; otherwise round((n_eff × personal + `shrinkPriorN` × prior) / (n_eff + `shrinkPriorN`)), clipped to `minEasyDays`…`maxEasyDays`, where the prior is the default, or after a break the same estimate from before it. Source: "your data" from `yoursMinNEff`, "blend" below.
- **Which activities count**: the main activity always; another counts once its own high-load days (≥ `groupShare` of the day's load, and no day within `evaluation.groupCleanDays` on which the other counted activities alone reach the mid-load cut) move a dependable overnight marker over nights 1–2 by at least `qualify.minStdEffect` × the all-history SD in the expected direction, CI excluding zero, from at least `minHighPerHalf` days. Counted load is the load of counting activities. With no dependable marker every activity counts.
- **Recovery window**: each high or very-high day up to the last day sets an earliest hard day = its day + the easy days of its band and activity + 1; the latest binds. Mid days set no window.

## 9. Today (`status.ts`)

**Readings.** For each dependable or supporting overnight marker (and each unvalidated one with at least `qualify.unvalidatedMinNights` nights): z = (mean of the last `windowNights` values − the baseline before them − the part your recent load explains) × direction ÷ sd3 of the normal range. The explained part is your recency-weighted learned response at each lag × that day's load (in units of your high-load cut), averaged over the window's nights; it is used only when the response is in the expected direction. So the ordinary rise after a high-load day is not read as a warning (the recovery window covers it). Markers whose clean-night deviations correlate at `status.clusterR` or more (sleeping HR and lowest sleeping HR) form one cluster and count as **one vote**. Caution at `amberZ`, back off at `redZ`. The easy-run reading is its latest z within `runLookbackDays`: amber at `runAmberZ` at most, *corroborated* only when a dependable or supporting overnight marker is at `runCorroborateZ` or more, otherwise noted and not acted on.

**Possible illness.** The latest night's wrist temperature at least `exclusions.illnessTempC` above its 28-night median (with menstrual-cycle data, the median of the same phase, §4a) **and** sleeping HR or breathing rate (watch or another overnight device) at z ≥ `status.illnessZ`, whatever their tier.

**Advice** (`decideStatus`, a pure function). First match wins:

1. no overnight data at all (from a watch, ring or strap), or fewer than `degrade.newUserNights` nights → no readiness call ("building baseline");
2. possible illness → no hard training;
3. **red** when dependable overnight markers from ≥ 2 clusters are at `redZ` or more, or one is at `redZ` in this window and in the previous window that shares no night with it (`windowNights` earlier); unvalidated markers never make red;
4. **amber** inside the recovery window (with the date); when a dependable overnight marker is at `amberZ` or more (a single red-level reading that did not repeat counts here; the stronger wording needs two clusters); when an unvalidated marker is at `qualify.unvalidatedZ` in this window and the previous non-overlapping one; or when the easy-run reading is at `runAmberZ` or more and an overnight marker is at `runCorroborateZ` or more;
5. no dependable marker with a recent reading → no readiness call ("go by how you feel");
6. otherwise → clear.

Every status lists the markers used with their z-scores and a **confidence line** from the best out-of-sample R² among them: below `status.confidence.lowR2` (or none), "Your markers explain little of night-to-night variation; treat this as a nudge."; otherwise "Your markers follow your training load moderately well (up to x% …)".

**Volume gate.** For each of the last two complete weeks, each dependable overnight marker's weekly mean must be within SWC of its baseline. With no dependable overnight marker the gate fails ("nothing to gate on").

## 10. Plan tracking (`plan.ts`)

`trackPlan(plan, sessions, gaps, status, today)` is a pure function: **today is an input**. The app passes the device's local date; the command line passes the export's last day. Same plan, data and date ⇒ same result.

- Each plan day has a `kind`, an optional `activity` (a group, `any`, or an exact Apple workout type; default: strength days → strength, rest → none, others → any training) and optional `targets`: minutes, km, hr (average), hrCap (peak), hrZone (share of time in a range, from the heart-rate histogram), pace or speedKmh (median moving speed), fastMinutes, effort, load (TRIMP). Ranges are [low, high] with null for no limit.
- **State of each day**:
  - after today → upcoming;
  - today, or on/before today but after the export's last day → today / **awaiting data** (flagged: load a newer export);
  - covered by the export: matching workouts found → **done** if every checkable target is met, **off target** otherwise; none found → **missed** (key/trial days done a day early or late → moved a day). Key and trial days also need a hard session. Rest days are done when no training is recorded.
- **Next 21 days from today**: key and trial days are checked against the binding high-load day and the easy days of its band and activity (a planned key or trial session counts as a high-load day of its activity, a planned long one as mid), and against the earliest hard date. "Hard effort" accepts sessions labelled hard or hard by your rating, or on a high-load day. Older analyses use their class-based gaps.

## 10a. In-app inputs (`UserInputs`)

`analyze(raw, config, plan, onStep, inputs)`: a corrected date of birth or sex (source "you"), effort ratings made in the app for unrated workouts (precedence: your rating on the watch, then the app's, then Apple's estimate, then the assumed effort) and race days from the journal. They are hashed into `inputsHash`: same export + config + inputs ⇒ same result. They are stored on the device and, when signed in, in the table `user_inputs` (migration 0004), and apply at the next analysis because the export itself is not kept.

## 10b. Missing data (`degrade.ts`)

`capabilities.mode` and notes, from one table so the screens and the status say the same thing:

| Situation | What works | What is shown instead |
|---|---|---|
| No overnight source (no watch, ring or strap gave sleeping HR or breathing rate) | workouts, durations, distances; sRPE if rated | no readiness call ("needs overnight data (a watch, ring or strap worn to sleep)"); a ring's or strap's own markers give readiness like the watch's; load = sRPE × factor or `load.assumedEffort` × minutes × factor; HR max from the age prior, LTHR 0.88 × HR max ("estimated from age") |
| Fewer than `degrade.newUserNights` nights | anchors, load, labels | "Building baseline", no readiness call; recovery days = research defaults |
| No marker validated (fewer than `qualify.minHighPerHalf` high-load days in a half) | baselines and readings | "unvalidated": amber at most |
| Watch without per-second HR | TRIMP and intensity from averages | no time in zones; LTHR from workout averages (low) |
| No effort ratings | heart-rate and speed rules | unrated strength = effort 5, flagged; prompt to rate (in the Workout app or here) |
| No GPS or speed | heart-rate intensity, duration | structure unknown unless the watch recorded steps; no easy pace |
| Other devices overnight | `_ext` markers (§4b) | tested separately, never mixed |
| Strength first, no dependable marker | sRPE load, strength labels | "markers don't track your lifting; the spacing rule applies" |

## 11. Known limits

- The "long" rule is relative to the previous 90 days. After a jump in routine, for example from 35-minute runs to 60-minute run-walks, the new routine reads as "long" for some weeks.
- Per-second workout heart rate exists only on newer watchOS versions; before it, intensity, zones and LTHR come from workout averages (lower confidence, §10b).
- Structure from speed: hilly steady runs can look variable or run–walk (uphill walking); the split is monthly, so a month whose histogram shows a jog peak where walking usually is moves the split (one export: 0.83 of step-defined run–walks and intervals found from speed with monthly splits, 0.95 with one split). No grade-adjusted speed yet.
- Easy-run HR needs per-second heart rate and speed. Progressive, variable and interval runs are not scored, and a family with fewer than `easyRun.minRef` earlier runs (90, else 180 days, at least `refMinDaysAfter` days after a high-load day) gives no reading. People who vary their structure often get few readings.
- HR max is one value for every activity; LTHR is learned for running and cycling, and other sports use the running value (else cycling, else 0.88 × HR max). Cycling zones use Friel's cycling percentages of LTHR.
- Strength load is sRPE × a factor learned from your own endurance sessions; without ratings it is the assumed effort × minutes, flagged. Overnight markers may never validate for people who mostly lift.
- Qualification tests many markers with no multiple-comparison correction; the time split (both halves) is the guard, and "supporting" is deliberately weaker. The activity-group test uses the pooled response at the "supporting" effect size.
- The response to load is learned slowly on purpose (§7). A real change shows only after the change check has 180 days of recent data and 180 days of earlier data.
- One person's export was used to set the engineering defaults; `npm run validate` (§12) should be run on other people's exports (women, strength-first users, non-raters, cyclists) before trusting them.

## 12. Validation (`cli/validate.ts`)

`npm run validate -- <export.zip>` runs the analysis and writes aggregates only (no dates, no per-day values) to `validation-out/` (git-ignored): `validation.md` and `validation.json`. Checks, each with the review's reference value:

| Check | Pass when |
|---|---|
| Hard rule (heart rate and speed, no effort) against runs and rides rated ≥ 7 or ≤ 4 by you, using the previous month's anchors | balanced accuracy ≥ 0.85 (review: 0.92–0.94) |
| Out-of-sample r (60/40 split) of yesterday's load against "yesterday was hard" for next-night sleeping HR and breathing rate (7-day-half-life baseline, as in the review) | load r > 0 and ≥ class r − 0.02 |
| Easy-run HR per family: noise SD on clean runs, days 1–2 after high load against clean runs | ≥ 0.25 SD, CI above 0, ≥ 15 readings (a warn only means easy-run HR informs) |
| Run–walk and interval detection from speed against the watch's steps | ≥ 0.85 where speed covers ≥ 50 % of the run |
| Recency rolling origin (last 40 % of the span; refit per night on rows ≥ 2 days earlier): all history, half-lives 365/180/120/60 days and a 90-day window, paired 14-day block-bootstrap ΔMSE | 365-day half-life within 0.01 RMSE of all history; warns when any faster scheme is reliably better (a changed response) |
| Change check history: weekly as-of days from the first day it can run | two-in-a-row firings ≤ 10 % of checks |

It also prints the slope of next-night deviation on yesterday's load per 183-day period, the question behind the recency choice: has the response itself changed?
