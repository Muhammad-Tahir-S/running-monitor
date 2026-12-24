// Every threshold the engine uses lives here. Changing any value changes the
// config hash written into the analysis, so results stay traceable.
import { hashString } from './stats';

export const ENGINE_VERSION = '0.5.0';
export const SCHEMA_VERSION = 2;

export const defaultConfig = {
  sessions: {
    mergeGapMin: 30, // workouts closer than this form one session
    minRunMin: 10, // a session counts as a run with at least this many running minutes
    eveningHour: 15, // local start hour from which a session counts as evening
  },
  refs: {
    hrMaxRank: 2, // HRmax = the Nth-highest session peak (2 = second highest, robust to one spike)
    fastSpeedQuantile: 0.9, // fast-running threshold = this quantile of moving GPS speeds
    movingSpeedMs: 1.0, // seconds at or above this speed count as moving
    fastBoutSec: 20, // minimum bout length for fast minutes
    typicalWindowDays: 90, // typical run length = median over this many previous days
    typicalMinSessions: 5,
  },
  classify: {
    sustainedHrFrac: 0.8, // hard (sustained): main running HR >= 80% of HRmax ...
    sustainedMinMin: 15, // ... over at least 15 minutes
    repeatedPeakFrac: 0.88, // hard (repeated): peak HR >= 88% of HRmax ...
    repeatedFastMin: 3, // ... and at least 3 fast minutes
    longRel: 1.33, // long: >= 1.33 x typical run time or distance ...
    longMinMin: 45, // ... and at least 45 min
    longMinKm: 6, // ... or 6 km
    longAbsMin: 75, // any run of 75 min or more is long
    // all workout types (sessions are judged within their activity group, see activity.ts)
    intensityFrac: 0.85, // hard (intensity): at least intensityMin minutes at >= 85% of HRmax ...
    intensityMin: 10, // ... (needs per-second heart rate; catches intervals, HIIT, circuits, sports)
    effortHard: 7, // hard (effort): Apple workout effort score >= 7 of 10 (your own rating wins over Apple's estimate)
    longAbsMinByGroup: { walk: 180, cycle: 150, swim: 60, cardio: 90 } as Record<string, number>, // absolute "long" for other groups
    longMinKmByGroup: { walk: 10, cycle: 30, swim: 2, cardio: 8 } as Record<string, number>, // distance floor for other groups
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
    illnessOtherSd: 1.0, // ... and sleeping HR, breathing rate or resting HR at least this many SDs above theirs
  },
  evaluation: {
    baselineDays: 14,
    baselineExtendDays: 28,
    baselineMinValues: 4,
    affectedAfterDays: 2, // nights 1..2 after a demanding session are not used for baselines
    noiseCleanDays: 4, // noise is measured on days at least this far from any demanding session
    kMin: -2,
    kMax: 4,
    bootstrapReps: 2000,
    seed: 20261220,
    dlHacLag: 3,
    dlBlockDays: 28,
    tierMinCoverage: 0.4,
    tierMinSessions: 8,
    dependableMinStdEffect: 0.25,
    supportingMinStdEffect: 0.15,
    groupCleanDays: 2, // an activity is tested only on days with no counted demanding session this many days either side
    maxGroupPasses: 3, // re-evaluations after adding an activity to the counted set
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
    minSessionsForPersonal: 10, // below this, the research default is used
    defaultEasyDays: { hard: 2, 'hard+long': 3, long: 1 } as Record<string, number>,
    maxEasyDays: 4,
  },
  status: {
    windowNights: 3,
    minNightsInWindow: 2,
    amberZ: 1.2,
    redZ: 2.0,
    runAmberZ: 1.5, // the easy-run reading can raise amber (never red), and only ...
    runCorroborateZ: 0.8, // ... when an overnight marker is at least this far up too
    runLookbackDays: 7,
  },
  performance: {
    gridGapSec: 10, // seconds a sample value is held on the 1-s grid when the next one is missing
    maxKmh: 35, // speed samples above this are sensor faults
    hrMin: 30, // heart-rate samples outside 30–230 bpm are sensor faults
    hrMax: 230,
    powerMin: 20,
    powerMax: 1000,
    minSpeedSamples: 20, // fewer running-speed samples than this in a run: use the GPS route instead
    binSec: 15, // bin width for pace steadiness
    minHalfSec: 120, // decoupling: each half needs at least this many moving seconds ...
    halfMatch: 0.15, // ... and outputs within 15% of each other (Couzens: steady sessions only)
    durabilityMin: 40, // durability (decoupling trend) uses steady runs of 40 minutes or more
    runWalkSpeedGap: 0.25, // watch steps: each run step at least 25% faster than the walk after it
    zonePct: [0.6, 0.7, 0.8, 0.9], // heart-rate zone edges as fractions of personal max HR
    maxSplits: 60,
    traceMax: 120,
    recordMeters: [100, 200, 400, 800, 1000, 1609.344, 3000, 5000, 10000],
    gpsMinEffortM: 400, // efforts shorter than this need Apple's speed samples, not GPS
    sustainedFromM: 200, // efforts of 200 m or more need every second at or above ...
    recordMinKmh: 5, // ... max(your walk/run split, 5 km/h): no walking inside a record, slow joggers still get records
    windowMin: [1, 2, 5, 10, 20, 30, 45, 60], // best mean speed and power windows (fatigue curve)
    peerDays: 120, // the latest run is compared with runs of the same structure and class in the last 120 days ...
    peerDurationTol: 0.3, // ... within 30% of its length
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
    progressivePct: 10, // continuous progressive: last third at least 10% faster (or slower) than the first
    minSteadyMin: 20, // shorter continuous runs are "variable": too short to call steady
    shortMaxMin: 2, // interval rep length: short < 2 min, long > 8 min, medium between
    longMinMin: 8,
    roundMin: 0.5, // run–walk pattern rounded to the nearest 0.5 min
    interimEasyHrFrac: 0.8, // until threshold anchors exist: a work bout is easy below 80% of HRmax
    split: {
      // personal walk/run split speed: the low point between the walking and running peaks of your speeds
      windowDays: 180,
      stopKmh: 1.5,
      maxKmh: 25,
      binKmh: 0.25,
      smoothBins: 3, // plan: 5; 5 bins (1.25 km/h) erased a real walking peak at 4.1 km/h next to a 5.9 km/h jog
      minPeakShare: 0.03, // share of seconds within the peak's smoothing window
      walkPeakMaxKmh: 6.5,
      minPeakRatio: 1.25,
      minKmh: 4,
      maxSplitKmh: 8,
      fallbackKmh: 6.5,
      unimodalFrac: 0.75, // one peak only: split = min(fallback, 0.75 × that peak), so slow joggers are not "walking"
      minSec: 1800,
      highSec: 18000,
    },
  },
  // Banister TRIMP: a × x × e^(b·x). b is 1.92 in Banister's male data and 1.67 in the female data; set it per person.
  trimp: { b: 1.92, a: 0.64 },
};

export type Config = typeof defaultConfig;

export function configHash(c: Config): string {
  return hashString(JSON.stringify(c)).toString(16);
}
