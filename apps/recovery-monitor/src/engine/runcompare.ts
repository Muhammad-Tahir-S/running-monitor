// Compare one run with runs of the same type over time (Performance › Compare). The peer rules are the engine's
// like-for-like levels (compare.ts, config `compare`): L1 same sport, structure family, pattern and intensity, and a
// duration within ±durationTol; L2 the same without the duration; L3 the same sport and family. The window is chosen
// from compare.windowDays. Peers are earlier runs only (as for the comparison on the run view); each run uses its own
// label (a workout inside a multi-workout session has its own). Pure and deterministic.
import type { Config } from './config';
import type { RunPerf } from './performance';
import { median } from './stats';

export type CompareLevel = 'L1' | 'L2' | 'L3';

export interface CompareMetric {
  key: string;
  label: string;
  unit: string;
  higherIsBetter: boolean | null; // null: neither (decoupling size is lower-better; cadence has no better)
  get: (r: RunPerf) => number;
  /** run–walks and intervals: the run-bout (work-bout) value */
  intermittent?: boolean;
}

const kmh = (sec: number) => (sec > 0 ? 3600 / sec : NaN);
const isInter = (r: RunPerf) => r.structure?.family === 'run-walk' || r.structure?.family === 'intervals';

/** The metrics, in display order. Pace and heart rate are the run-bout values for run–walks and intervals. */
export const COMPARE_METRICS: CompareMetric[] = [
  { key: 'pace', label: 'Pace', unit: 'min per km', higherIsBetter: false, get: (r) => (isInter(r) ? r.runPaceSecKm : r.paceSecKm) },
  { key: 'speed', label: 'Speed', unit: 'km/h', higherIsBetter: true, get: (r) => kmh(isInter(r) ? r.runPaceSecKm : r.paceSecKm) },
  // heart rate has no better direction here: peers at L2/L3 run at other paces, and a lower heart rate at an easier pace
  // is not better (review round 3, M7). Efficiency (metres per beat) is the heart rate judged against pace.
  { key: 'hr', label: 'Heart rate', unit: 'bpm', higherIsBetter: null, get: (r) => (isInter(r) ? r.runHr : r.hrAvg) },
  { key: 'efSpeed', label: 'Efficiency', unit: 'metres per beat', higherIsBetter: true, get: (r) => r.efSpeed },
  { key: 'efPower', label: 'Power per beat', unit: 'watts per beat', higherIsBetter: true, get: (r) => r.efPower },
  { key: 'decSpeed', label: 'Decoupling', unit: '% (size)', higherIsBetter: false, get: (r) => Math.abs(r.decSpeed) },
  { key: 'power', label: 'Power', unit: 'W', higherIsBetter: true, get: (r) => r.powerW },
  // cadence from the watch's step counts over the running seconds (the same seconds as pace); older analyses and runs
  // without step counts: the workout's average stride against its moving pace (both include the walks)
  { key: 'cadence', label: 'Cadence', unit: 'steps per minute', higherIsBetter: null, get: (r) => (r.cadenceSpm! > 0 ? r.cadenceSpm! : r.strideM > 0 && (r.movingPaceSecKm ?? r.paceSecKm) > 0 ? (60 * 1000) / (r.movingPaceSecKm ?? r.paceSecKm) / r.strideM : NaN) },
  { key: 'stride', label: 'Stride length', unit: 'm', higherIsBetter: null, get: (r) => r.strideM },
  { key: 'gct', label: 'Ground contact', unit: 'ms', higherIsBetter: false, get: (r) => r.gctMs },
  { key: 'vo', label: 'Vertical bounce', unit: 'cm', higherIsBetter: false, get: (r) => r.voCm },
  { key: 'hrDrop', label: 'Heart-rate drop in recoveries', unit: 'bpm', higherIsBetter: true, get: (r) => r.structure?.hrDrop ?? NaN, intermittent: true },
];

const dayOf = (iso: string) => Math.round(Date.parse(iso + 'T00:00:00Z') / 864e5);
const patternOf = (r: RunPerf) => r.label?.pattern ?? r.label?.family ?? r.structure?.pattern ?? r.structure?.family ?? '';
const familyOf = (r: RunPerf) => r.label?.family ?? r.structure?.family ?? 'unknown';
const intensityOf = (r: RunPerf) => r.label?.intensity ?? r.cls;

/** Peers of `target` at a level and window: earlier runs only. */
export function runPeers(target: RunPerf, runs: RunPerf[], level: CompareLevel, windowDays: number, c: Config): RunPerf[] {
  const d0 = dayOf(target.date);
  const base = runs.filter((r) => r !== target && (r.start < target.start || (r.start === target.start && r.workoutId < target.workoutId)) && dayOf(r.date) > d0 - windowDays && familyOf(r) === familyOf(target));
  if (level === 'L3') return base;
  const l2 = base.filter((r) => patternOf(r) === patternOf(target) && intensityOf(r) === intensityOf(target));
  if (level === 'L2') return l2;
  return l2.filter((r) => Math.abs(r.durationMin - target.durationMin) <= c.compare.durationTol * target.durationMin);
}

/** The closest level with at least compare.minPeers peers in the chosen window (default: the engine's L1 window). */
export function defaultLevel(target: RunPerf, runs: RunPerf[], c: Config, windowDays = c.compare.l1Days): CompareLevel {
  for (const L of ['L1', 'L2'] as const) if (runPeers(target, runs, L, windowDays, c).length >= c.compare.minPeers) return L;
  return 'L3';
}

/** Runs for the picker, newest first: every run, filtered by a search over its date, distance and structure. */
export function searchRuns<T extends Pick<RunPerf, 'date' | 'distKm'> & { start: number; workoutId: number }>(runs: T[], query: string, describe: (r: T) => string): T[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const out = [...runs].sort((a, b) => b.start - a.start || b.workoutId - a.workoutId);
  if (!words.length) return out;
  return out.filter((r) => {
    const text = `${r.date} ${describe(r)} ${Number.isFinite(r.distKm) ? r.distKm.toFixed(1) + ' km' : ''}`.toLowerCase();
    return words.every((w) => text.includes(w));
  });
}

export interface MetricComparison {
  key: string;
  value: number;
  peerMedian: number;
  n: number; // peers with a value
  /** share of peers with a lower value (0–100): where this run sits among them */
  percentile: number;
  /** share of peers this run beats, when the metric has a better direction */
  betterThanPct: number | null;
  /** share of peers this run is strictly above (0–100): the same count as betterThanPct, with no direction; what
   * heart rate shows (round 5, I2) */
  higherThanPct: number;
  series: { date: string; start: number; workoutId: number; value: number; target: boolean }[];
}

export function compareMetric(target: RunPerf, peers: RunPerf[], m: CompareMetric): MetricComparison | null {
  const v = m.get(target);
  if (!Number.isFinite(v)) return null;
  const xs = peers.map((r) => ({ r, v: m.get(r) })).filter((x) => Number.isFinite(x.v));
  const vals = xs.map((x) => x.v);
  const below = vals.filter((x) => x < v).length, equal = vals.filter((x) => x === v).length;
  const percentile = vals.length ? ((below + 0.5 * equal) / vals.length) * 100 : NaN;
  const betterThanPct = m.higherIsBetter === null || !vals.length ? null : (vals.filter((x) => (m.higherIsBetter ? v > x : v < x)).length / vals.length) * 100;
  const higherThanPct = vals.length ? (vals.filter((x) => v > x).length / vals.length) * 100 : NaN;
  const series = [...xs.map((x) => ({ date: x.r.date, start: x.r.start, workoutId: x.r.workoutId, value: x.v, target: false })), { date: target.date, start: target.start, workoutId: target.workoutId, value: v, target: true }].sort((a, b) => a.start - b.start || a.workoutId - b.workoutId);
  return { key: m.key, value: v, peerMedian: vals.length ? median(vals) : NaN, n: vals.length, percentile, betterThanPct, higherThanPct, series };
}

/** Every metric this run has, against its peers. */
export function compareRun(target: RunPerf, runs: RunPerf[], level: CompareLevel, windowDays: number, c: Config): { peers: RunPerf[]; metrics: MetricComparison[] } {
  const peers = runPeers(target, runs, level, windowDays, c);
  const metrics = COMPARE_METRICS.filter((m) => !m.intermittent || isInter(target))
    .map((m) => compareMetric(target, peers, m))
    .filter((x): x is MetricComparison => !!x);
  return { peers, metrics };
}
