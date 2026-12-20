// Core data shapes. RawData is what the parser extracts from an export;
// Analysis is the deterministic output of analyze().

export interface Series {
  t: number[]; // start, epoch s
  t2: number[]; // end, epoch s
  v: number[]; // numeric value (NaN for category records)
  off: number[]; // UTC offset (min) written in the timestamp
  src: number[]; // index into RawData.sources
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
}

export type SessionClass = 'hard' | 'hard+long' | 'long' | 'easy' | 'run-nodata' | 'other';

export interface Session {
  id: number;
  day: number; // local day of start
  date: string;
  start: number;
  off: number;
  startHour: number;
  evening: boolean;
  types: string[];
  workoutIds: number[];
  totalMin: number;
  runMin: number;
  runKm: number;
  runHrAvg: number; // duration-weighted over running workouts
  mainHrAvg: number; // HR avg of the longest running workout
  runHrMax: number;
  fastMin: number;
  best60Kmh: number;
  medMovingKmh: number;
  trimp: number;
  trimpSource: 'samples' | 'workout-average' | 'none';
  minAbove: Record<string, number>; // minutes above HR thresholds (dense HR only)
  hrMode: 'dense' | 'averaged' | 'none';
  tempC: number;
  humidity: number;
  typMin: number;
  typKm: number;
  crit: { sustained: boolean; repeated: boolean; longByTime: boolean; longByDist: boolean; longAbs: boolean };
  cls: SessionClass;
  excluded: boolean; // travel/illness window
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
}

export interface Analysis {
  schemaVersion: number;
  engineVersion: string;
  configHash: string;
  inputFingerprint: string;
  generatedFor: { firstDay: string; lastDay: string; asOf: string };
  config: unknown;
  audit: Record<string, unknown>;
  refs: Record<string, number | string>;
  sessions: Session[];
  markers: MarkerDef[];
  daily: { day: string; [k: string]: number | string | null }[];
  evaluation: MarkerEval[];
  trajectories: Trajectory[];
  dl: DlCoef[];
  easyRun: Record<string, unknown>;
  recoveryGaps: { cls: string; easyDays: number; source: string; detail: string }[];
  status: Record<string, unknown>;
  weekly: Record<string, number | string>[];
  monthly: Record<string, number | string>[];
  plan: Record<string, unknown> | null;
  conclusions: { id: string; text: string; evidence: string }[];
}
