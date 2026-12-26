// Every threshold the engine uses lives here. Changing any value changes the
// config hash written into the analysis, so results stay traceable.
import { hashString } from './stats';

export const ENGINE_VERSION = '0.15.0';
export const SCHEMA_VERSION = 8; // 8: round 6 (walking-HR hour offsets from load-free days, recovery margin from the regression's residual SD, source 'pre-break', label 'blend');  7: round 5 (recovery days from a distributed-lag regression, source 'at least', walking HR at a reference cadence);  6: round 4 (recovery days need every later morning back, walking HR per minute with per-sample timing, power/cadence evidence); 5: round 3

export const defaultConfig = {
  sessions: {
    mergeGapMin: 30, // workouts closer than this form one session
    minRunMin: 10, // a session counts as a run with at least this many running minutes
    eveningHour: 15, // local start hour from which a session counts as evening
  },
  classify: {
    // hard (METHOD §3): at or above your threshold heart rate (or 0.97 × critical speed) for hardAtLtMin minutes, or
    // at or above hardNearLtFrac × LTHR for hardNearLtMin minutes, or rated effortHard+ unless heart rate contradicts it
    hardAtLtMin: 10,
    hardNearLtMin: 20,
    hardNearLtFrac: 0.95,
    effortHard: 7, // Apple workout effort score >= 7 of 10 (your own rating wins over Apple's estimate) ...
    effortContradictMin: 5, // ... unless dense heart rate shows fewer than 5 minutes above your easy ceiling: "hard (by your rating)"
    longRel: 1.33, // long: >= 1.33 x typical run time or distance ...
    longMinMin: 45, // ... and at least 45 min
    longMinKm: 6, // ... or 6 km
    longAbsMin: 75, // any run of 75 min or more is long
    longAbsMinByGroup: { walk: 180, cycle: 150, swim: 60, cardio: 90 } as Record<string, number>, // absolute "long" for other groups
    longMinKmByGroup: { walk: 10, cycle: 30, swim: 2, cardio: 8 } as Record<string, number>, // distance floor for other groups
    typicalWindowDays: 90, // typical session length = median over this many previous days ...
    typicalMinSessions: 5, // ... of at least this many sessions (else all earlier sessions)
  },
  anchors: {
    // personal anchors (METHOD §2), re-estimated at every month end from trailing windows
    hrMaxDays: 730, // HRmax: 2nd-highest validated peak of the last 24 months ...
    hrMaxRank: 2,
    spikeAvgFrac: 0.75, // a workout maximum counts only if the workout average is at least 75% of it
    tanakaA: 208, // age prior: 208 − 0.7 × age (Tanaka 2001) ...
    tanakaB: 0.7,
    priorLowBpm: 10, // ... observed below prior − 10: never went hard, use the prior
    priorHighBpm: 25, // ... observed above prior + 25: possible artefact, use the 3rd-highest
    agreeBpm: 3, // high confidence when 3+ candidates agree within 3 bpm
    defaultHrMax: 190,
    maxGapSec: 30, // per-second heart-rate windows: no gap longer than 30 s
    restDays: 60, // resting HR: median of Apple's resting HR over the last 60 days ...
    minRestValues: 10,
    restFromSleepBpm: 4, // ... else the sleeping-HR floor + 4 bpm ...
    defaultRest: 60, // ... else 60
    thresholdDays: 180, // LTHR, critical speed, threshold power: last 180 days ...
    thresholdFallbackDays: 365, // ... else 365 with lower confidence
    friel20Frac: 0.95, // LTHR ≈ 0.95 × best 20-min HR of a near-maximal effort (Friel)
    nearMaxFrac: 0.85, // near-maximal: mean ≥ 0.85 × HRmax, or rated ≥ effortHard
    effortHard: 7,
    effort30Min: 30, // 30–60 min continuous hard efforts: LTHR ≈ mean HR of the last 20 min
    effort60Min: 60,
    lthrFallbackFrac: 0.88, // no qualifying effort: 0.88 × HRmax, low confidence
    crossMinRated: 5, // ratings cross-check needs 5 rated sessions on each side
    crossEasyRated: 4,
    crossEasyP: 0.75,
    easyCeilFrac: 0.89, // easy ceiling = 0.89 × LTHR (top of Friel's zone 2)
    csWindowsMin: [3, 6, 12], // critical speed: distance = CS·t + D′ over the best 3, 6 and 12 min
    csMinSteadyRuns: 6, // fallback: speed at LTHR from steady runs
    easyDays: 90, // easy speed per structure: last 90 days ...
    easyFallbackDays: 180, // ... else 180 ...
    easyMinSessions: 6, // ... from at least 6 runs
    easyTimeFrac: 0.8, // runs below the easy ceiling for 80% of their heart-rate seconds
    changePct: 0.05, // a change of more than 5% or 5 bpm between checkpoints is shown with its date
    changeBpm: 5,
  },
  zones: {
    runPctLthr: [0.85, 0.9, 0.95, 1.0], // Friel running zones: Z1 < 85% LTHR, Z2 85–89, Z3 90–94, Z4 95–99, Z5 ≥ 100
    cyclePctLthr: [0.81, 0.9, 0.94, 1.0], // Friel cycling: Z1 < 81%, Z2 81–89, Z3 90–93, Z4 94–99, Z5 ≥ 100 (checked against TrainingPeaks, Friel's quick guide, Dec 2026)
    speedEasyFrac: 0.8, // running speed domains: easy < 0.80 × CS ...
    speedHardFrac: 0.97, // ... hard ≥ 0.97 × CS
  },
  taxonomy: {
    // session label = sport / structure / intensity / duration (METHOD §4)
    easyShare: 0.9, // easy: at least 90% of the time easy (and not moderate or hard by the rules below)
    moderateMin: 15, // moderate: at least 15 minutes moderate or hard
    shortRel: 0.67, // short: at most 0.67 × the typical duration of the same sport and structure family
    srpeDays: 180, // strength, sport, other: sRPE (effort × minutes) against your own sessions of the same type ...
    srpeMinRated: 8, // ... needs 8 rated sessions in 180 days ...
    srpePct: [0.4, 0.8] as [number, number], // ... easy ≤ P40, hard ≥ P80
    effortScale: { easyMax: 4, hardMin: 7 }, // otherwise the absolute effort scale
    hrOscReps: 3, // HIIT and sports: 3 rises above 0.9 × LTHR separated by falls of more than 15 bpm ...
    hrOscFrac: 0.9,
    hrOscDropBpm: 15, // ... give pattern "intervals (HR)"
    cyclePowerFrac: 0.6, // cycling bouts: work at or above 0.6 × threshold power
    raceDistancesM: [1609.344, 3000, 5000, 10000, 21097.5, 42195],
    raceTolPct: 3, // a continuous run within ±3% of a standard distance ...
    raceHrFrac: 0.97, // ... at a mean heart rate of 0.97 × LTHR or more is a race
  },
  compare: {
    // like-for-like comparison levels; never across structure families
    l1Days: 180, // L1: same pattern, same intensity, duration within ±durationTol, last 180 days; L2: without duration
    l3Days: 365, // L3: same sport and structure family, last 365 days
    durationTol: 0.3,
    minPeers: 3,
    windowDays: [90, 180, 365, 730], // Performance › Compare: the peer windows you can choose (l1Days is the default)
  },
  degrade: {
    newUserNights: 14, // fewer nights with overnight data than this: "building baseline", no readiness call
    ratingsMost: 0.6, // "most" sessions rated from this share
  },
  cycle: {
    // menstrual-cycle phases (context and the illness screen only; Goodale 2019)
    minGapDays: 10, // a period starts on a flow day with no flow in the previous 10 days
    lutealDays: 14, // luteal = the 14 days before the next period
    minCycles: 2, // needs 2 complete cycles of 21–45 days in the last 180 days
    refCycles: 3, // temperature reference: the same phase in the previous 3 cycles
    minLen: 21,
    maxLen: 45,
    lateGraceDays: 0, // after the projected next period start with no flow logged, the phase is unknown (review I7)
  },
  // walking heart rate from the watch's heart-rate samples while walking (walking.ts; round 3, R1)
  walkingHr: {
    postWorkoutExcludeH: 7, // walks within 7 hours after the end of a load workout are left out (still raised by it)
    loadWalkTypes: ['Hiking'] as string[], // walking-type workouts that are load, not a measurement (round 4, I5) ...
    walkLoadMinMin: 120, // ... and walking workouts longer than 2 hours
    stepMaxSpanSec: 600, // step-count records up to 10 minutes long (the watch's own counts)
    minSpm: 90, // walking: 90 steps per minute up to maxSpm, a fixed band (round 5, I6: not the split learned from runs) ...
    maxSpm: 140,
    minCoverSec: 50, // ... over at least 50 s of the minute ...
    minBoutMin: 3, // ... in bouts of at least 3 consecutive minutes ...
    skipFirstMin: 1, // ... without their first minute (heart rate still settling)
    minSamplesPerDay: 5, // a day's value needs 5 heart-rate samples in such minutes (a minute-weighted median, round 4 I4)
    minDays: 30, // fewer days with a value in the export: Apple's daily walking heart rate instead, labelled as such
    // which sessions start the 7-hour exclusion (round 5, I5): by the session's own load, whatever the workout type:
    // at least minLoadFracP33 × that day's P33 cut of your training days' load (half of where the mid band starts, so
    // an easy run counts and a short stretch or yoga does not); fallbackMinLoad while there is no cut yet
    minLoadFracP33: 0.5,
    fallbackMinLoad: 20,
    // like for like (round 5, I4): heart rate moved to refSpm with your within-walk slope (bpm per spm), shrunk towards
    // slopePrior with the weight of slopePriorSxx spm² of within-bout cadence variation and kept in [slopeMin, slopeMax] ...
    refSpm: 110,
    slopePrior: 0.4,
    slopePriorSxx: 2000,
    slopeMin: 0,
    slopeMax: 1.2,
    // ... and to the whole day's level with your offset for its hours of the day (blocks starting at these local
    // hours): the median over the last hourLookbackDays of the block's median minus the day's median, from days with
    // at least hourMinMinutes such minutes; 0 until hourMinDays such days
    hourBlocks: [5, 11, 15, 19] as number[],
    hourLookbackDays: 120,
    hourMinMinutes: 5,
    hourMinDays: 5,
    // ... from days clear of load only (round 6, C1): no load session that day, and none ended within hourCleanH
    // hours before any of the day's walking minutes
    hourCleanH: 48,
  },
  nights: {
    sessionGapMin: 90,
    minAsleepH: 3,
    minHrSamples: 30,
  },
  exclusions: {
    travelPadDays: 2,
    illnessPadDays: 2,
    illnessTempC: 0.5, // wrist temperature at least this far above its 28-day median ...
    illnessOtherSd: 1.0, // ... and sleeping HR or breathing rate (watch or ring) at least this many SDs above theirs (same markers as the live screen)
  },
  evaluation: {
    kMin: -2, // response curves from 2 nights before to 4 nights after a load-band day
    kMax: 4,
    bootstrapReps: 2000,
    seed: 20261220,
    dlHacLag: 3, // distributed-lag regressions: Newey–West errors with lag 3 ...
    dlBlockDays: 28, // ... and fixed effects for 28-day blocks
    tierMinCoverage: 0.4, // a marker needs values on 40% of days
    groupCleanDays: 2, // an activity is tested only on days with no other counted high-load day this many days either side
    maxGroupPasses: 3, // re-evaluations after adding an activity to the counted set
  },
  qualify: {
    // which markers work for you (METHOD §6): all history plus a time split
    minStdEffect: 0.15, // each half: nights 1–2 after high-load days at least 0.15 SD above low/rest days, expected direction
    minHighPerHalf: 8, // each half needs 8 high-load days with data, else "unvalidated"
    groupShare: 0.6, // a load-band day belongs to an activity that supplies at least 60% of its load
    groupBusyCut: 'p33' as 'p33' | 'p67', // an activity is tested away from days where other counted activities alone reach this cut (mid load)
    unvalidatedMinNights: 14, // an unvalidated marker with 14+ nights can still raise amber (never red) ...
    unvalidatedZ: 2.0, // ... at z 2.0 on two consecutive readings
  },
  recency: {
    // the only recency knobs for baselines and responses (METHOD §7; review R4)
    baselineHalfLifeDays: 10, // baseline level: exponentially weighted mean of prior nights, 10-day half-life ...
    baselineMinNights: 5, // ... at least 5 nights ...
    baselineLookbackDays: 70, // ... over the last 70 days (weights beyond 7 half-lives are under 1%) ...
    baselineExcludeAfterHigh: [1, 2], // ... leaving out nights 1–2 after high and very-high load days
    noiseWindowDays: 90, // normal range: SD of deviations on clean nights over the last 90 days ...
    noiseMinCleanNights: 20, // ... at least 20, else all history (marked)
    noiseCleanAfterHighDays: 3, // clean: no high-load day in the prior 3 days
    responseHalfLifeDays: 365, // response to load: 365-day half-life ...
    responseMinHalfLifeDays: 180, // ... never shorter than 180 ...
    responseFastHalfLifeDays: 120, // ... except 120 when the change check fires
    responseMinEffN: 8, // personal response estimates need an effective n of 8 events
    shrinkPriorN: 10, // shrinkage towards the research default (or the pre-break estimate), weight 10
    // minEarlierDays (engineering, found by the validator): the earlier side needs as many days as the recent side;
    // with less, start-up effects (baselines and load bands still forming) made the check fire on a constant response
    changeCheck: { recentDays: 180, minEarlierDays: 180, minStdDiff: 0.15, blockDays: 14, reps: 2000, stepDays: 7 },
    reset: { gapDays: 56, onDeviceChange: true, anchorChangeFrac: 0.05, anchorChangeConfirm: 1 }, // an anchor move must still hold 1 checkpoint later (review M7)
  },
  easyRun: {
    // Easy-run heart rate, like for like (METHOD §5): each steady easy run, or the run bouts of each run–walk pattern,
    // against earlier runs of the same family at a matched speed and temperature. No calendar trend term.
    skipMin: 10, // steady runs: heart rate and speed from minute 10 on
    minUnitMin: 8, // a reading needs at least this many minutes in its unit (steady part or run bouts)
    refDays: 90, // reference: earlier runs of the same family in the last 90 days ...
    refFallbackDays: 180, // ... or 180 when there are fewer than minRef
    minRef: 6,
    refMinDaysAfter: 3, // reference runs are at least this many days after a demanding (P4+: high-load) day
    minSlopeRuns: 8, // the speed slope is limited to its 90% range over the last 365 days, from at least 8 runs ...
    slopeCi: 0.9,
    betaPrior: [2, 12] as [number, number], // ... else to this prior range (bpm per km/h)
    minNoise: 1.5, // bpm floor for the reading's noise
    cleanAfterDays: 3, // noise and the days-since bins: runs this many days or more after a demanding day are "clean"
  },
  recovery: {
    // easy days after each load band, per activity (METHOD §8): research defaults (Stanley 2013), shrunk towards your data
    defaultEasyDays: { mid: 1, high: 2, 'very-high': 3 } as Record<string, number>,
    strengthEasyDays: { mid: 1, high: 2, 'very-high': 2 } as Record<string, number>, // the 48 h spacing rule
    maxEasyDays: 4,
    minEasyDays: 1,
    yoursMinNEff: 30, // a measured result is "your data" from an effective n of 30 (3 × the prior's weight
    // shrinkPriorN, so the data outweighs it); from responseMinEffN to 30 it is a "blend" that is never below the prior
    // a morning is raised when its mean deviation is beyond the SWC and its two-sided ciLevel CI excludes zero; back
    // when its one-sided backLevel upper bound is below the SWC (an equivalence bound on the bad side only: below the
    // baseline is not "raised"). Both use Student-t quantiles with df = effective n − 1 and the small-sample variance
    // (round 4, I3). Recovery is measured only when every dependable marker is back on every morning after its last
    // raised one, up to kMax (round 4, C1, C2, I2).
    ciLevel: 0.95,
    backLevel: 0.95,
    // the margin ("smallest worthwhile change") for raised and back (round 6, I1): marginSdFrac × the weighted residual
    // SD of the marker's own distributed-lag regression (the modelled responses taken out, so more training cannot
    // widen it), × swcMult; the marker's noise SWC (0.5 × the SD of its clean-night deviations) only if the fit fails
    marginSdFrac: 0.5,
    marginFrom: 'residual' as 'residual' | 'noise', // 'noise': the noise SWC as given (tests with stand-in evaluators)
    swcMult: 1,
    // the responses come from one distributed-lag regression per marker over all days (round 5, C1): Newey–West
    // errors with this lag, the HC1 small-sample factor and Student-t bounds; band·activity columns with fewer than
    // responseMinEffN days are pooled into their band's "other" column
    hacLag: 3,
    // backfitting (round 6, I1): the fitted responses are taken off the raw values, the baseline rebuilt from the rest
    // and the model fitted again, this many times (0: deviations from the rolling baseline as they are)
    backfitIters: 3,
  },
  status: {
    windowNights: 3,
    minNightsInWindow: 2,
    amberZ: 1.2,
    redZ: 2.0,
    runAmberZ: 1.5, // the easy-run reading can raise amber (never red), and only ...
    runCorroborateZ: 0.8, // ... when an overnight marker is at least this far up too
    runLookbackDays: 7,
    illnessZ: 1.2, // possible illness: wrist temperature up and sleeping HR or breathing rate at z 1.2 or more
    confidence: { lowR2: 0.1 }, // below this out-of-sample R², the status says it is a nudge
    clusterR: 0.7, // markers whose clean-night deviations correlate at least this much are one vote (review I3)
  },
  performance: {
    gridGapSec: 10, // seconds a sample value is held on the 1-s grid when the next one is missing
    maxKmh: 35, // speed samples above this are sensor faults
    hrMin: 30, // heart-rate samples outside 30–230 bpm are sensor faults
    hrMax: 230,
    powerMin: 20,
    powerMax: 1000,
    minSpeedSamples: 20, // fewer running-speed samples than this in a run: use the GPS route instead ...
    maxSpeedSampleGapSec: 10, // ... and when their median spacing is longer than this (sparse samples) and a route exists
    binSec: 15, // bin width for pace steadiness
    minHalfSec: 120, // decoupling: each half needs at least this many moving seconds ...
    halfMatch: 0.15, // ... and outputs within 15% of each other (Couzens: steady sessions only)
    minRunningSec: 120, // run metrics use running seconds (runningMask: cadence where the watch counted steps, else smoothed speed at or above your walk/run split); with fewer, moving seconds
    stepMaxSpanSec: 60, // step-count records up to 60 s long are the watch's workout counts (cadence)
    cadenceSmoothSec: 10, // cadence is averaged over 10 s ...
    runCadenceSpm: 140, // ... running at or above 140 steps per minute (walking is about 100–130), unless your own split is found:
    cadenceSplit: {
      // your walk/run cadence split (round 4, M5): the low point between your walking and running cadence peaks
      binSpm: 2,
      minSec: 1800, // from at least 30 minutes of moving seconds with cadence
      minPeakShare: 0.03, // a peak holds at least 3% of the seconds (3-bin window)
      walkPeakMaxSpm: 132, // walking peaks lie below 132 spm; running peaks at or above
      minPeakGapSpm: 16, // walking and running peaks at least 16 spm apart
      belowRunPeakSpm: 12, // no walking peak: 12 spm below the running peak, at most runCadenceSpm
      minSpm: 120, // bounded to 120–150
      maxSpm: 150,
    },
    hrLagSec: 30, // efficiency and decoupling leave out the first 30 s of running after a walk or stop ...
    hrLagMinWalkSec: 10, // ... of at least 10 s (heart rate lags the change of pace)
    durabilityMin: 40, // durability (decoupling trend) uses steady runs of 40 minutes or more
    runWalkSpeedGap: 0.25, // watch steps: each run step at least 25% faster than the walk after it
    maxSplits: 60,
    traceMax: 120,
    recordMeters: [100, 200, 400, 800, 1000, 1609.344, 3000, 5000, 10000],
    gpsMinEffortM: 400, // efforts shorter than this need Apple's speed samples, not GPS
    sustainedFromM: 200, // efforts of 200 m or more need every second at or above ...
    recordMinKmh: 5, // ... max(your walk/run split, 5 km/h): no walking inside a record, slow joggers still get records
    windowMin: [1, 2, 3, 5, 6, 10, 12, 20, 30, 45, 60], // best mean speed and power windows (fatigue curve; 3, 6, 12 for critical speed)
    // artefact rejection for records, best efforts, peak speed and critical speed (artefacts.ts; review round 3, C1).
    // A burst of speed is kept when what else the watch measured backs it, and rejected when it contradicts it.
    artefact: {
      // suspect samples: above the soft prior, or a burst well above the speeds around them
      priorFloorKmh: 26, // soft prior: max(26 km/h, ...
      priorMult: 1.15, // ... 1.15 × your 2nd-best 10-s speed of earlier runs, from what was kept) ...
      priorRank: 2,
      priorMinRuns: 3,
      priorWindowSec: 10,
      // round 5, I7: a faster unverified 10-s speed reached in repeatRuns separate earlier runs within repeatDays counts
      // towards the prior (the repeatRuns-th best of them): repeated, consistent efforts are not glitches
      repeatRuns: 3,
      repeatDays: 180,
      // ... only when they agree (the lowest at least repeatAgree × the highest of them) and happened at least
      // repeatMinApartM apart (GPS position of each burst), so a glitch that recurs at one spot of one route does not
      // count; runs without a route cannot confirm one another (round 6, M4)
      repeatAgree: 0.9,
      repeatMinApartM: 200,
      contextSec: 30, // a burst: at least 1.5 × and 6 km/h above the median speed within ±30 s
      burstRatio: 1.5,
      burstMinDiffKmh: 6,
      // evidence, strongest first: Apple's running power (it is computed from speed, grade and weight, and the watch
      // leaves it out on seconds it does not trust), then the step cadence and stride, then the heart-rate response
      powerMatchSec: 1.5, // a power sample within 1.5 s of the speed sample (the watch writes them together)
      powerCoverMin: 0.5, // the run "has power" when half its running samples (≥ powerRatioMinKmh) have one ...
      powerLocalSec: 30, // ... but a sample's missing power contradicts it only when its running neighbours within ±30 s ...
      powerLocalCoverMin: 0.9, // ... have power on at least 90% of samples; otherwise cadence, heart rate or duration decide
      powerRatioMinKmh: 7, // the run's watts per km/h: median over steady samples at or above 7 km/h ...
      powerSteadyPct: 10, // ... (both neighbours within 10%: power and speed are out of step while you speed up or slow down) ...
      powerRatioMinN: 20, // ... from at least 20 of them, else the median of your earlier runs' ratios
      speedPerPowerMax: 1.4, // a sample more than 1.4 × the speed its power implies is contradicted
      powerSpikeRatio: 1.8, // a power second (at ≥ powerRatioMinKmh) more than 1.8 × what the kept speed implies is dropped (hills stay inside)
      stepCoverMin: 0.5, // step cadence needs step counts on half the span's seconds
      strideMaxM: 2.6, // speed ÷ cadence above 2.6 m per step is not running at that speed
      vetoMaxSpm: 125, // cadence overrides power only when clearly walking (below 125 spm) ...
      vetoStrideM: 3.2, // ... or with a stride over 3.2 m (round 4, I7)
      hrPreSec: 15, // heart-rate response: the highest within 40 s after the span against the lowest in the 15 s
      hrResponseSec: 40, // before it ...
      hrRiseBpm: 8, // ... at least 8 bpm higher
      // no evidence at all (no power, no steps, no heart rate): a burst below the prior must last as long as a stride,
      // and speed above the prior must be sustained (a glitch is a few samples)
      burstMinSec: 8,
      sustainSec: 20,
      gpsWinSec: 10, // GPS check: the route's highest speed within ±5 s of the sample (the route lags) ...
      gpsMaxRatio: 1.4, // ... a sample more than 1.4 × that ...
      gpsMinDiffKmh: 4, // ... and 4 km/h above it is rejected, unless its power backs it
    },
  },
  structure: {
    // Structure detection (METHOD §4): bouts from the watch's interval steps, else from speed segmented at your
    // personal walk/run split speed; stops (< stopKmh) are neither bouts nor moving time.
    smoothSec: 15, // rolling median of speed ...
    smoothMinValues: 5,
    interpGapSec: 10, // ... after linear interpolation across gaps of up to 10 s (sparse GPS routes), as the review's detector did
    minSteps: 6,
    minBoutSec: 20,
    minWorkBouts: 3,
    minRecBouts: 3,
    maxWorkCv: 0.35, // robust CV (1.4826 × MAD / median) of the middle work-bout durations, so one skipped walk does not hide a pattern
    regularTol: 0.5, // at least minWorkBouts work bouts within ±50% of the middle work-bout median (one long jog plus two short pieces is not a pattern)
    minBoutSpeedRatio: 1.25, // work bouts at least 25% faster than recovery bouts
    steadyCv: 0.1, // continuous steady: CV of 30-s mean speed at most 0.10
    steadyBinSec: 30,
    steadyBinMinSec: 10, // a 30-s bin needs this many moving seconds
    progressivePct: 10, // continuous progressive: last third at least 10% faster (or slower) than the first ...
    warmupMin: 10, // ... after the first 10 minutes (at most a quarter of the run), on running seconds ...
    monotoneTolPct: 3, // ... with the middle third between them (3% tolerance)
    minSpeedCover: 0.5, // continuous runs with speed on fewer than half their seconds: structure unknown
    minSteadyMin: 20, // shorter continuous runs are "variable": too short to call steady
    shortMaxMin: 2, // interval rep length: short < 2 min, long > 8 min, medium between
    longMinMin: 8,
    edgeExtraMaxMin: 15, // engineering: a warm-up or cool-down of up to 15 min merged into the first or last work bout
    roundMin: 0.5, // run–walk pattern rounded to the nearest 0.5 min
    workEasyEffortMax: 4, // a work bout with neither heart rate nor speed is easy when the session was rated 4 or less
    split: {
      // personal walk/run split speed: the low point between the walking and running peaks of your speeds
      windowDays: 180,
      stopKmh: 1.5,
      maxKmh: 25,
      binKmh: 0.25,
      smoothBins: 3, // plan: 5; 5 bins (1.25 km/h) erased a real walking peak at 4.1 km/h next to a 5.9 km/h jog
      minPeakShare: 0.03, // share of seconds within the peak's smoothing window
      walkPeakMaxKmh: 6.5,
      walkDominantMaxKmh: 5.5, // the tallest peak counts as walking (walking dominates) only below this; above, it is a jog
      minPeakRatio: 1.25,
      minKmh: 4,
      maxSplitKmh: 8,
      fallbackKmh: 6.5,
      unimodalFrac: 0.75, // one peak only: split = min(fallback, 0.75 × that peak), so slow joggers are not "walking"
      minSec: 1800,
      highSec: 18000,
    },
  },
  // Banister TRIMP: a × x × e^(b·x), with the coefficients for your sex (Banister: male 0.64/1.92, female 0.86/1.67;
  // unknown: b = 1.80 from the review, a = 0.75 between the two)
  trimp: { male: { a: 0.64, b: 1.92 }, female: { a: 0.86, b: 1.67 }, unknown: { a: 0.75, b: 1.8 } } as Record<'male' | 'female' | 'unknown', { a: number; b: number }>,
  load: {
    // session load (METHOD §5): TRIMP for endurance with heart rate; sRPE (effort × minutes) × your TRIMP-per-sRPE
    // factor for strength, and the larger of the two for rated intervals, sports and other sessions
    bandDays: 90, // personal load band: today's load as a percentile of your training days in the last 90 days ...
    bandMinDays: 10, // ... needing 10 training days (else all earlier training days; else from the session label)
    bandPct: { low: 0.33, high: 0.67, veryHigh: 0.9 },
    factorDays: 180, // TRIMP per sRPE unit: median over rated endurance sessions with heart rate in the last 180 days ...
    factorMinSessions: 10, // ... from at least 10 (else every earlier rated endurance session; else the default)
    factorDefault: 0.2,
    assumedEffort: 5, // unrated strength (and sessions with no heart rate): effort 5, flagged
    walkTrainingModerateMin: 20, // a walk is training when at least 20 minutes are moderate or hard
    fitnessTau: 42, // fitness and fatigue display: exponentially weighted load, time constants 42 and 7 days (no ratio)
    fatigueTau: 7,
  },
};

export type Config = typeof defaultConfig;

/** Checks the config's own constraints; the analysis refuses to run on an inconsistent config. */
export function validateConfig(c: Config): void {
  const r = c.recency;
  if (r.responseHalfLifeDays < r.responseMinHalfLifeDays) throw new Error(`config: recency.responseHalfLifeDays (${r.responseHalfLifeDays}) is below its floor responseMinHalfLifeDays (${r.responseMinHalfLifeDays})`);
  if (r.responseFastHalfLifeDays > r.responseHalfLifeDays) throw new Error('config: recency.responseFastHalfLifeDays must not exceed responseHalfLifeDays');
}

export function configHash(c: Config): string {
  return hashString(JSON.stringify(c)).toString(16);
}
