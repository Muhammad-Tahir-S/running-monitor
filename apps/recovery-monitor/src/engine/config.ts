// Every threshold the engine uses lives here. Changing any value changes the
// config hash written into the analysis, so results stay traceable.
import { hashString } from './stats';

export const ENGINE_VERSION = '0.4.0';
export const SCHEMA_VERSION = 1;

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
    windowMin: 15,
    minWindowMin: 8,
    skipFirstMin: 0,
    minGpsCoverage: 0.8,
    cleanAfterDays: 5, // runs this many days or more after a demanding session form the reference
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
    runAmberZ: 1.0,
    runRedZ: 1.5,
    runLookbackDays: 7,
  },
  performance: {
    moveKmh: 4.5, // a second counts as moving at or above this speed
    maxKmh: 35, // speed samples above this are sensor faults
    hrMin: 30, // heart-rate samples outside 30–230 bpm are sensor faults
    hrMax: 230,
    powerMin: 20,
    powerMax: 1000,
    minSpeedSamples: 20, // fewer running-speed samples than this in a run: use the GPS route instead
    binSec: 15, // bin width for pace steadiness
    minHalfSec: 120, // decoupling: each half needs at least this many moving seconds ...
    halfMatch: 0.15, // ... and outputs within 15% of each other (Couzens: steady sessions only)
    steadyCv: 0.25, // steady: moving-speed variation at most 25% ...
    minSteadyMin: 20, // ... over at least 20 minutes, and not a run–walk
    durabilityMin: 40, // durability (decoupling trend) uses steady runs of 40 minutes or more
    runWalkSpeedGap: 0.25, // run–walk: each run step at least 25% faster than the walk after it
    zonePct: [0.6, 0.7, 0.8, 0.9], // heart-rate zone edges as fractions of personal max HR
    maxSplits: 60,
    traceMax: 120,
    recordMeters: [100, 200, 400, 800, 1000, 1609.344, 3000, 5000, 10000],
    gpsMinEffortM: 400, // efforts shorter than this need Apple's speed samples, not GPS
    sustainedFromM: 200, // efforts of 200 m or more need every second at or above ...
    sustainedMinKmh: 8, // ... 8 km/h (no walking inside a record)
    windowMin: [1, 2, 5, 10, 20, 30, 45, 60], // best mean speed and power windows (fatigue curve)
    peerDays: 120, // the latest run is compared with runs of the same class in the last 120 days ...
    peerDurationTol: 0.3, // ... within 30% of its length
  },
  // Banister TRIMP: a × x × e^(b·x). b is 1.92 in Banister's male data and 1.67 in the female data; set it per person.
  trimp: { b: 1.92, a: 0.64 },
};

export type Config = typeof defaultConfig;

export function configHash(c: Config): string {
  return hashString(JSON.stringify(c)).toString(16);
}
