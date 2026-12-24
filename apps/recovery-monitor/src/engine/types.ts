// Core data shapes. RawData is what the parser extracts from an export;
// Analysis is the deterministic output of analyze().

/** How much a personal value can be trusted: from enough of your own data (high), some (medium), little or an
 * estimate (low), or a fixed default because there was nothing to learn from (default). */
export type Confidence = 'high' | 'medium' | 'low' | 'default';

/** Every personal value carries where it came from, so the screens can show it and nothing is a silent guess. */
export interface PersonalValue<T = number> {
  value: T; // NaN / null when not computable
  source: string; // machine id, e.g. 'tanaka-prior', 'best-20min', 'apple-rhr-60d', 'config-fallback'
  detail: string; // one plain-English line for the screens
  window: string; // e.g. 'last 730 days to 2026-12-24' or 'all history'
  n: number; // observations behind it
  confidence: Confidence;
  flags?: string[]; // e.g. ['possible-artefact', 'anchors-disagree-with-ratings']
}

export interface Series {
  t: number[]; // start, epoch s
  t2: number[]; // end, epoch s
  v: number[]; // numeric value (NaN for category records)
  off: number[]; // UTC offset (min) written in the timestamp
  src: number[]; // index into RawData.sources
  cat?: string[]; // category records (e.g. MenstrualFlow): the value without Apple's prefix
}

/** From the export's <Me> element. */
export interface Profile {
  dob: string | null; // YYYY-MM-DD
  sex: 'male' | 'female' | 'other' | null;
}

export interface HrvSeries extends Series {
  rmssd: number[]; // ms, from beat timestamps (NaN if unavailable)
  sdnnBeats: number[];
  nBeats: number[];
}

export interface SleepSeries extends Series {
  stage: string[]; // e.g. AsleepCore, AsleepDeep, AsleepREM, AsleepUnspecified, Awake, InBed
  tz: (string | null)[];
}

export interface RawWorkout {
  id: number;
  type: string; // e.g. Running, Walking, Cycling
  src: number;
  t: number;
  t2: number;
  off: number;
  durationMin: number;
  hrAvg: number;
  hrMin: number;
  hrMax: number;
  distKm: number;
  tempC: number;
  humidity: number; // %
  indoor: number; // 0/1/NaN
  tz: string | null;
  route: string | null; // route file basename
  kcal: number; // active energy, kcal
  elevM: number; // elevation ascended, m
  /** workout-level averages of Apple's running metrics (NaN when absent) */
  powerW: number;
  speedKmh: number;
  gctMs: number; // ground contact time
  voCm: number; // vertical oscillation
  strideM: number;
  /** the watch's own interval steps (WorkoutActivity), e.g. the runs and walks of a run–walk */
  steps: WorkoutStep[];
}

export interface WorkoutStep {
  t: number;
  t2: number;
  durationMin: number;
  distKm: number;
  hrAvg: number;
  hrMin: number;
  speedKmh: number;
  powerW: number;
}

export interface Route {
  t: Float64Array; // epoch s
  lat: Float64Array;
  lon: Float64Array;
  speed: Float64Array; // m/s from device (NaN if absent)
  hacc: Float64Array;
}

export interface SourceInfo {
  name: string;
  isWatch: boolean;
}

export interface RawData {
  sources: SourceInfo[];
  /** date of birth and biological sex from <Me>; absent in raw data cached by older versions */
  me?: Profile;
  records: Record<string, Series>;
  hrv: HrvSeries;
  sleep: SleepSeries;
  workouts: RawWorkout[];
  routes: Record<string, Route>;
  audit: {
    recordCountsByTypeMonth: Record<string, Record<string, number>>;
    devicesByMonth: Record<string, Record<string, number>>; // month -> "hardware software" -> count (watch HR)
    exportDate: string | null;
    xmlBytes: number;
    routeFiles: number;
    routeFilesParsed: number;
    parseSeconds: number;
  };
  fingerprint: string;
  /** the fingerprint without step counts (as before round 4): keys dismissals saved by older builds */
  fingerprintNoSteps?: string;
}

export type SessionClass = 'hard' | 'hard+long' | 'long' | 'easy' | 'nodata' | 'other';

export interface Session {
  id: number;
  day: number; // local day of start
  date: string;
  start: number;
  off: number;
  startHour: number;
  evening: boolean;
  types: string[];
  /** dominant activity group (most minutes among training workouts) */
  group: import('./activity').ActivityGroup;
  /** minutes, distance and main heart rate of the dominant group's workouts */
  groupMin: number;
  groupKm: number;
  groupHrMax: number;
  /** highest workout effort score in the session (1–10), your own rating preferred over Apple's estimate */
  effort: number;
  effortSource: 'you' | 'app' | 'apple' | 'none';
  workoutIds: number[];
  totalMin: number;
  runMin: number;
  runKm: number;
  runHrAvg: number; // duration-weighted over running workouts
  mainHrAvg: number; // HR avg of the longest running workout (other groups: the longest workout of the group with HR)
  /** minutes of that main workout (the averaged-heart-rate threshold rules need it long enough) */
  mainMin: number;
  mainWorkoutId?: number;
  /** run sessions of several run workouts: each run workout's own label (structure, intensity, minutes) */
  partLabels?: Record<number, import('./taxonomy').SessionLabel>;
  runHrMax: number;
  fastMin: number;
  best60Kmh: number;
  medMovingKmh: number;
  trimp: number;
  trimpSource: 'samples' | 'mixed' | 'workout-average' | 'none';
  trimpCoef?: 'male' | 'female' | 'unknown'; // which Banister coefficients were used
  /** the session load used everywhere (TRIMP, or sRPE × your factor; METHOD §5) */
  load?: import('./load').SessionLoad;
  /** minutes at or above the easy ceiling, 0.95 × LTHR and LTHR (dense HR), and at or above 0.97 × critical speed */
  minAbove: Record<string, number>;
  hrMode: 'dense' | 'averaged' | 'none';
  tempC: number;
  humidity: number;
  typMin: number;
  typKm: number;
  crit: { atThreshold: boolean; nearThreshold: boolean; effort: boolean; effortContradicted: boolean; longByTime: boolean; longByDist: boolean; longAbs: boolean };
  /** rated 7+ but heart rate stayed easy: "hard (by your rating)"; the class stays easy or long */
  hardByRating?: boolean;
  /** the anchors checkpoint (month end) used for this session */
  anchorsAsOf?: string;
  /** the personal load band of the session's day (counted load) */
  dayBand?: string;
  /** sport / structure / intensity / duration (absent for non-training sessions and older analyses) */
  label?: import('./taxonomy').SessionLabel;
  /** one entry per workout in the session, for checking plan targets */
  parts: SessionPart[];
  cls: SessionClass;
  /** whether this session counts as training load for recovery (its activity group was shown to move your markers) */
  counts: boolean;
  excluded: boolean; // travel/illness window
}

export interface SessionPart {
  type: string; // Apple workout type, e.g. Running, Cycling, FunctionalStrengthTraining
  min: number;
  km: number; // NaN if not recorded
  hrAvg: number;
  hrMax: number;
  movingKmh: number; // median moving GPS speed (runs/walks with a route), else NaN
  fastMin: number; // minutes in fast bouts (runs with a route), else 0
  effort: number; // workout effort score 1–10, NaN if none
  trimp: number;
  /** seconds spent at each heart rate, from per-second samples: [first bpm, s, s, …]; empty if not recorded */
  hrHist: number[];
  watch?: boolean; // recorded by the watch
  dense?: boolean; // ≥ 4 instantaneous heart-rate samples per minute
  hr30Max?: number; // highest 30-s mean heart rate (dense only)
  hr20Best?: number; // best 20-min mean heart rate (dense, ≥ 90% coverage, no gap > 30 s)
  last20?: number; // mean heart rate of the last 20 minutes (dense, workouts of 20+ minutes)
}

export interface MarkerDef {
  id: string;
  label: string;
  unit: string;
  kind: 'nightly' | 'daily' | 'run';
  dir: 1 | -1 | 0; // direction expected after hard training (+1 up, -1 down, 0 none expected)
  decimals: number;
  what: string;
  research: string;
}

export interface Trajectory {
  marker: string;
  cls: string;
  k: number;
  mean: number;
  lo: number;
  hi: number;
  n: number;
}

export interface DlCoef {
  marker: string;
  cls: string;
  lag: number;
  est: number;
  lo: number;
  hi: number;
}

export type Tier = 'dependable' | 'supporting' | 'too-noisy' | 'insufficient';

export interface MarkerEval {
  id: string;
  label: string;
  unit: string;
  kind: string;
  dir: number;
  coverage: number; // share of days in the analysis span with a value
  nValues: number;
  typical: number;
  noiseSd: number;
  swc: number;
  sd3: number; // SD of 3-value rolling means of deviations on clean days
  nHard: number;
  hardK1: Trajectory | null;
  hardK2: Trajectory | null;
  bestStdEffect: number; // largest directional standardised effect with CI excluding 0 (hard or hard+long, k=1..2)
  dlAgrees: boolean;
  consistency: number; // share of hard sessions whose k=1 (or k=2) deviation points in the expected direction
  tier: Tier;
  reasons: string[];
  timeToBaseline: Record<string, string>;
  /** the reported response to load: recency-weighted, from the last break; β12 = nights 1–2 per "high day for you" */
  response?: { beta12: number; lo: number; hi: number; std: number; lags?: { lag: number; est: number }[] } | null;
  /** the qualification's unweighted all-history response */
  fullHistory?: { beta12: number; lo: number; hi: number } | null;
  /** time split: nights 1–2 contrast (high vs low/rest load days) in SD units, high days with data, and the half's DL CI */
  halves?: { early: { contrast: number; n: number; betaLo: number; betaHi: number }; late: { contrast: number; n: number; betaLo: number; betaHi: number }; splitDay: number };
  oosR2?: number; // out-of-sample R² of the load model, earlier half → later half
  noiseScope?: 'window' | 'all-history';
  changing?: boolean; // the change check fired on both of the last two weekly checks
  halfLifeUsed?: number;
}

export interface Flag {
  marker: string;
  label: string;
  tier: Tier;
  value: number;
  unit: string;
  z: number;
  level: 'green' | 'amber' | 'red' | 'na';
  detail: string;
  /** easy_hr only: whether an overnight marker was up too. An uncorroborated easy-run reading is noted, not acted on. */
  corroborated?: boolean;
  /** the part of `value` your recent load explains (your learned response × the load of the nights' days); z is scored
   * on value − expected (review I3) */
  expected?: number;
  /** markers whose deviations move together (r ≥ status.clusterR) share a cluster and count as one vote */
  cluster?: string;
  /** The same reading for each recent day (nightly markers) or easy run (easy_hr), oldest first, for charts. */
  recent?: { day: string; value: number; z: number }[];
}

export interface Analysis {
  schemaVersion: number;
  engineVersion: string;
  configHash: string;
  inputFingerprint: string;
  /** see RawData.fingerprintNoSteps (round 5) */
  inputFingerprintNoSteps?: string;
  /** hash of the in-app inputs (profile corrections, ratings, race tags): same export + config + inputs ⇒ same result */
  inputsHash?: string;
  /** other devices supplying `_ext` markers: source name → marker ids */
  extSources?: Record<string, string[]>;
  /** what this export supports, and what is shown instead (METHOD §11) */
  capabilities?: import('./degrade').Capabilities;
  generatedFor: { firstDay: string; lastDay: string; asOf: string };
  config: unknown;
  audit: Record<string, unknown>;
  refs: Record<string, number | string>;
  sessions: Session[];
  /** personal anchors: the latest values with their sources, dated changes, and slim monthly checkpoints */
  anchors?: { latest: import('./anchors').Anchors; changes: import('./anchors').AnchorTimeline['changes']; checkpoints: { asOf: string; hrMax: number; hrRest: number; lthrRun: number; lthrCycle: number; cs: number }[] };
  /** body mass and VO2max (latest; display only) */
  profile?: { bodyMassKg: number; vo2max: number };
  /** training load by day: the 7-day sum (acute), fitness and fatigue (exponentially weighted, 42 and 7 days), the day's
   * load and personal band. `chronic` only in older analyses. */
  load?: { day: string; acute: number; chronic?: number; trimp: number; load?: number; fitness?: number; fatigue?: number; band?: string }[];
  /** each day's load and personal band (percentile of your own training days) */
  dayLoads?: import('./load').DayLoad[];
  /** how each run went and how running is changing (descriptive only) */
  performance?: import('./performance').Performance;
  /** sessions before the analysis span (before the first night of marker data): volume and performance history only */
  earlierSessions?: Session[];
  /** each training session of the last 365 days against similar earlier sessions (never across structures) */
  comparisons?: import('./compare').Comparison[];
  /** what kinds of data this export holds (counts and first/last day), so screens show only what the data supports */
  available?: Record<import('./available').AvailableKey, import('./available').Available>;
  markers: MarkerDef[];
  /** where walking heart rate came from (round 3, R1): the watch's walking minutes, or Apple's daily value */
  /** your walk/run cadence split (steps per minute; round 4, M5) */
  cadenceSplit?: { value: number; source: 'yours' | 'default'; walkPeak: number; runPeak: number };
  walkingHr?: { source: 'samples' | 'apple-daily'; sampleDays: number; excludedMinutes: number; insideMinutes?: number; backgroundMinutes?: number; workoutMinutes?: number; postSessionDays?: number; excludeH: number; cadenceSlope?: number; refSpm?: number; hourOffsets?: Record<string, number>; loadSessions?: number };
  daily: { day: string; [k: string]: number | string | null }[];
  evaluation: MarkerEval[];
  trajectories: Trajectory[];
  dl: DlCoef[];
  easyRun: Record<string, unknown>;
  /** schema 3: easy days per load band and activity (`key` = band·group); older analyses: per class (`cls`) */
  recoveryGaps: import('./recovery').RecoveryGap[];
  /** breaks in the data: responses are re-learned from the latest one */
  breaks?: import('./breaks').Break[];
  /** the activity group with the most training minutes */
  primaryGroup?: string;
  /** per activity group: do its hard/long sessions move the dependable markers (and so count as recovery load)? */
  groupTests?: { group: string; sessions: number; clean?: number; counts: boolean; reason: string; responses: { marker: string; mean: number; lo: number; hi: number; n: number; std: number }[] }[];
  status: Record<string, unknown>;
  weekly: Record<string, number | string>[];
  monthly: Record<string, number | string>[];
  plan: Record<string, unknown> | null;
  conclusions: { id: string; text: string; evidence: string }[];
}
