// Personal anchors: every value the rules are scaled by, learned from this person's own data with a stated source,
// window and confidence, re-estimated at every month end from trailing windows (METHOD §2).
import type { Config } from './config';
import type { Confidence, PersonalValue, Profile, RawWorkout, Session } from './types';
import { bestWindowAt, grid, meanWhere, sorted, type RunSeries } from './runseries';
import { lowerBound, type HrSamples } from './sessions';
import type { RawData } from './types';
import type { Structure } from './structure';
import { familyKey } from './structure';
import { dayToIso, isoToDay } from './time';
import { median, ols, quantile } from './stats';
import { sportKey } from './sessions';

const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));

/** Histogram peaks and the split between walking and running, from pooled smoothed speeds (km/h). Exported for tests. */
export function splitFromSpeeds(speeds: ArrayLike<number>, c: Config, window = 'given speeds'): PersonalValue {
  const k = c.structure.split;
  const nb = Math.round((k.maxKmh - k.stopKmh) / k.binKmh);
  const hist = new Float64Array(nb);
  let total = 0;
  for (let i = 0; i < speeds.length; i++) {
    const v = speeds[i];
    if (!(v >= k.stopKmh && v <= k.maxKmh)) continue;
    hist[Math.min(nb - 1, Math.floor((v - k.stopKmh) / k.binKmh))]++;
    total++;
  }
  const centre = (b: number) => k.stopKmh + (b + 0.5) * k.binKmh;
  const fallback = (why: string): PersonalValue => ({ value: k.fallbackKmh, source: 'config-fallback', detail: why, window, n: total, confidence: 'default' });
  if (total < k.minSec) return fallback(total ? `only ${Math.round(total / 60)} minutes of running speed: using the default ${k.fallbackKmh} km/h` : `no running speed data: using the default ${k.fallbackKmh} km/h`);
  // centred moving average over smoothBins bins
  const h = Math.floor(k.smoothBins / 2);
  const sm = new Float64Array(nb);
  for (let b = 0; b < nb; b++) {
    let s = 0, n = 0;
    for (let j = Math.max(0, b - h); j <= Math.min(nb - 1, b + h); j++) {
      s += hist[j];
      n++;
    }
    sm[b] = s / n;
  }
  const peaks: number[] = [];
  for (let b = 0; b < nb; b++) {
    const left = b > 0 ? sm[b - 1] : -1, right = b < nb - 1 ? sm[b + 1] : -1;
    if (sm[b] > left && sm[b] >= right && (sm[b] * Math.min(k.smoothBins, nb)) / total >= k.minPeakShare) peaks.push(b);
  }
  const byHeight = (a: number, b: number) => sm[b] - sm[a] || a - b;
  // In a run, running is the dominant gait: the tallest peak is the running speed and the walking peak is the tallest
  // one clearly below it (and below walkPeakMaxKmh). A slow jogger who also does intervals has peaks at walking, jogging
  // and interval speed; taking the tallest low peak as "walking" there made the jog walking (split 6.9 km/h for a
  // 5.5 km/h jogger, review B3). When walking itself dominates (1:4 run–walks), the tallest peak is the walk and the
  // running peak is the tallest one clearly above it.
  const tallest = [...peaks].sort(byHeight)[0];
  let walkPeak: number | undefined, runPeak: number | undefined;
  if (tallest !== undefined) {
    const below = peaks.filter((b) => b < tallest && centre(b) < k.walkPeakMaxKmh && k.minPeakRatio * centre(b) <= centre(tallest)).sort(byHeight)[0];
    if (below !== undefined) [walkPeak, runPeak] = [below, tallest];
    else if (centre(tallest) < k.walkDominantMaxKmh) {
      const above = peaks.filter((b) => b > tallest && centre(b) >= k.minPeakRatio * centre(tallest)).sort(byHeight)[0];
      if (above !== undefined) [walkPeak, runPeak] = [tallest, above];
    }
  }
  const conf = total >= k.highSec ? 'high' : 'medium';
  if (walkPeak !== undefined && runPeak !== undefined) {
    let lo = walkPeak;
    for (let b = walkPeak; b <= runPeak; b++) if (sm[b] < sm[lo]) lo = b;
    const split = centre(lo);
    if (split >= k.minKmh && split <= k.maxSplitKmh)
      return {
        value: split,
        source: 'speed-histogram',
        detail: `low point between your walking (${centre(walkPeak).toFixed(1)} km/h) and running (${centre(runPeak).toFixed(1)} km/h) speeds, from ${Math.round(total / 60)} minutes of runs`,
        window,
        n: total,
        confidence: conf,
      };
  }
  // one peak only (no walking breaks seen): the dominant peak is the running speed, and the split sits well below it
  const main = peaks.length ? [...peaks].sort(byHeight)[0] : undefined;
  const rp = runPeak ?? main;
  if (rp !== undefined) {
    const v = clamp(Math.min(k.fallbackKmh, k.unimodalFrac * centre(rp)), k.minKmh, k.maxSplitKmh);
    return { value: v, source: 'unimodal-guard', detail: `no separate walking speed seen; ${Math.round(k.unimodalFrac * 100)}% of your usual running speed (${centre(rp).toFixed(1)} km/h)`, window, n: total, confidence: 'low' };
  }
  return fallback(`no clear running speed: using the default ${k.fallbackKmh} km/h`);
}

/** The person's walk/run split speed as of `asOfDay`, from smoothed speeds of runs in the window (METHOD §2). */
export function walkRunSplit(series: Map<number, RunSeries>, runDays: Map<number, number>, asOfDay: number, c: Config): PersonalValue {
  const k = c.structure.split;
  const pooled: number[] = [];
  for (const [id, s] of [...series].sort((a, b) => a[0] - b[0])) {
    const d = runDays.get(id);
    if (d === undefined || d <= asOfDay - k.windowDays || d > asOfDay) continue;
    for (let i = 0; i < s.smooth.length; i++) if (Number.isFinite(s.smooth[i])) pooled.push(s.smooth[i]);
  }
  return splitFromSpeeds(pooled, c, `last ${k.windowDays} days to ${dayToIso(asOfDay)}`);
}

export type Sport = 'run' | 'cycle' | 'other';

export interface Anchors {
  asOf: string; // checkpoint day (ISO)
  age: PersonalValue;
  sex: PersonalValue<'male' | 'female' | 'unknown'>;
  hrMax: PersonalValue;
  hrRest: PersonalValue;
  lthr: Record<Sport, PersonalValue>;
  easyCeiling: Record<Sport, PersonalValue>; // easyCeilFrac × LTHR
  cs: PersonalValue; // critical speed, km/h
  ftp: PersonalValue; // threshold power (cycling), W
  easySpeed: Record<string, PersonalValue>; // 'steady' | 'run-walk 4:1:run' | 'run-walk 4:1:walk' …
  walkRunSplit: PersonalValue;
}

export interface AnchorTimeline {
  checkpoints: Anchors[]; // the priors (the day before the data), then one per calendar month end (capped at the last day), oldest first
  at(day: number): Anchors; // point-in-time: the latest checkpoint strictly before the day (review I1)
  latest: Anchors;
  changes: { anchor: string; from: number; to: number; date: string }[];
}

const LOWER: Record<Confidence, Confidence> = { high: 'medium', medium: 'low', low: 'low', default: 'default' };
export const lower = (c: Confidence) => LOWER[c];
const pv = <T = number>(value: T, source: string, detail: string, window: string, n: number, confidence: Confidence, flags?: string[]): PersonalValue<T> => ({ value, source, detail, window, n, confidence, ...(flags?.length ? { flags } : {}) });
const winText = (days: number, E: number) => `last ${days} days to ${dayToIso(E)}`;
const r0 = (x: number) => Math.round(x);

/** Full years from a date of birth to day E. */
export function ageAt(dob: string, E: number): number {
  const b = isoToDay(dob);
  const [by, bm, bd] = dob.split('-').map(Number);
  const e = new Date(E * 864e5);
  let age = e.getUTCFullYear() - by;
  if (e.getUTCMonth() + 1 < bm || (e.getUTCMonth() + 1 === bm && e.getUTCDate() < bd)) age--;
  return E >= b ? age : NaN;
}

/** HRmax from validated session peaks (METHOD §2). `cands` are one peak per session with its day. */
export function hrMaxFrom(cands: { day: number; v: number }[], age: number, E: number, c: Config): PersonalValue {
  const k = c.anchors;
  const window = winText(k.hrMaxDays, E);
  const xs = cands.filter((x) => x.day > E - k.hrMaxDays && x.day <= E && Number.isFinite(x.v)).map((x) => x.v).sort((a, b) => b - a);
  const prior = Number.isFinite(age) ? k.tanakaA - k.tanakaB * age : NaN;
  const agree = (v: number) => xs.filter((x) => Math.abs(x - v) <= k.agreeBpm).length;
  if (!xs.length) {
    if (Number.isFinite(prior)) return pv(prior, 'tanaka-prior', `estimated from age (${k.tanakaA} − ${k.tanakaB} × ${age}): no workout peaks in the window`, window, 0, 'low');
    return pv(k.defaultHrMax, 'config-fallback', `no workout peaks and no date of birth: the default ${k.defaultHrMax} bpm`, window, 0, 'default');
  }
  const rank = Math.min(k.hrMaxRank, xs.length);
  const observed = xs[rank - 1];
  const ord = (i: number) => (i === 1 ? 'highest' : i === 2 ? '2nd-highest' : i === 3 ? '3rd-highest' : `${i}th-highest`);
  if (!Number.isFinite(prior)) {
    return pv(observed, 'workout-peaks', `${ord(rank)} of ${xs.length} validated peaks (no date of birth to check it against)`, window, xs.length, agree(observed) >= 3 ? 'medium' : 'low', ['no-age']);
  }
  if (observed > prior + k.priorHighBpm) {
    const third = xs[Math.min(2, xs.length - 1)];
    const conf: Confidence = third > prior + k.priorHighBpm ? 'low' : agree(third) >= 3 ? 'medium' : 'medium';
    return pv(third, 'workout-peaks', `${ord(Math.min(3, xs.length))} of ${xs.length} validated peaks: the ${ord(rank)} (${r0(observed)}) is far above what is typical for your age (${r0(prior)}) and looks like a sensor spike`, window, xs.length, conf, ['possible-artefact']);
  }
  if (observed >= prior - k.priorLowBpm) {
    return pv(observed, 'workout-peaks', `${ord(rank)} of ${xs.length} validated peaks`, window, xs.length, agree(observed) >= 3 ? 'high' : 'medium');
  }
  return pv(prior, 'tanaka-prior', `estimated from age: your workouts have not reached it (highest validated ${r0(xs[0])} bpm)`, window, xs.length, 'low');
}

/** One HRmax candidate per session (watch workouts only): the highest 30-s mean of dense heart rate, else the
 * workout maximum when the workout average is at least spikeAvgFrac of it (a crude spike check). NaN if none. */
export function peakCandidate(parts: Pick<import('./types').SessionPart, 'watch' | 'dense' | 'hr30Max' | 'hrMax' | 'hrAvg'>[], c: Config): number {
  const watch = parts.filter((p) => p.watch);
  const dense = watch.filter((p) => p.dense && Number.isFinite(p.hr30Max ?? NaN));
  if (dense.length) return Math.max(...dense.map((p) => p.hr30Max!));
  const ok = watch.filter((p) => Number.isFinite(p.hrMax) && Number.isFinite(p.hrAvg) && p.hrAvg >= c.anchors.spikeAvgFrac * p.hrMax).map((p) => p.hrMax);
  return ok.length ? Math.max(...ok) : NaN;
}

/** Resting HR: Apple's resting HR over the last 60 days, else the sleeping-HR floor + 4, else 60. */
export function hrRestFrom(rhr: { day: number; v: number }[], nightLow: { day: number; v: number }[], E: number, c: Config): PersonalValue {
  const k = c.anchors;
  const window = winText(k.restDays, E);
  const xs = rhr.filter((x) => x.day > E - k.restDays && x.day <= E && Number.isFinite(x.v)).map((x) => x.v);
  if (xs.length >= k.minRestValues) return pv(median(xs), 'apple-rhr-60d', `median of Apple's resting heart rate on ${xs.length} days`, window, xs.length, xs.length >= 30 ? 'high' : 'medium');
  const ys = nightLow.filter((x) => x.day > E - k.restDays && x.day <= E && Number.isFinite(x.v)).map((x) => x.v);
  if (ys.length >= k.minRestValues) return pv(median(ys) + k.restFromSleepBpm, 'sleep-floor', `lowest sleeping heart rate (median of ${ys.length} nights) + ${k.restFromSleepBpm} bpm`, window, ys.length, 'low');
  return pv(k.defaultRest, 'config-fallback', `not enough resting data: the default ${k.defaultRest} bpm`, window, 0, 'default');
}

/** One session's main workout of a sport, as an LTHR candidate. */
export interface LthrCandidate {
  day: number;
  min: number; // workout minutes
  hr20Best: number; // best 20-min mean (dense), NaN if none
  last20: number; // mean of the last 20 minutes, NaN if none
  mean: number; // workout mean HR
  effort: number; // session effort, NaN if unrated
  continuous: boolean; // no work/recovery structure
  dense: boolean;
}
export interface RatedSession {
  day: number;
  effort: number;
  hr: number; // main-workout mean HR
}

/** LTHR for one sport (METHOD §2): the highest qualifying estimate in 180 days (365 with lower confidence), else
 * 0.88 × HRmax; cross-checked against your effort ratings. */
export function lthrFrom(cands: LthrCandidate[], rated: RatedSession[], hrMax: number, E: number, c: Config, opts: { allowAverage?: boolean } = {}): PersonalValue {
  const k = c.anchors;
  const estimates = (days: number) => {
    const out: { v: number; how: string }[] = [];
    for (const x of cands) {
      if (x.day <= E - days || x.day > E) continue;
      const hard = x.effort >= k.effortHard;
      if (x.dense && Number.isFinite(x.hr20Best) && (x.hr20Best >= k.nearMaxFrac * hrMax || hard)) out.push({ v: k.friel20Frac * x.hr20Best, how: '20min' });
      if (x.continuous && x.min >= k.effort30Min && x.min <= k.effort60Min && (hard || x.mean >= k.nearMaxFrac * hrMax)) {
        if (x.dense && Number.isFinite(x.last20)) out.push({ v: x.last20, how: 'last20' });
        else if (!x.dense && opts.allowAverage && Number.isFinite(x.mean)) out.push({ v: x.mean, how: 'average' });
      }
      // no dense heart rate (older watchOS): a continuous 20–60 min workout average, rated hard or ≥ 0.85 × HRmax
      if (!x.dense && opts.allowAverage && x.continuous && x.min >= 20 && x.min < k.effort30Min && (hard || x.mean >= k.nearMaxFrac * hrMax) && Number.isFinite(x.mean)) out.push({ v: x.mean, how: 'average' });
    }
    return out;
  };
  let window = winText(k.thresholdDays, E);
  let est = estimates(k.thresholdDays);
  let step = 0;
  if (!est.length) {
    est = estimates(k.thresholdFallbackDays);
    window = winText(k.thresholdFallbackDays, E);
    step = 1;
  }
  let val: PersonalValue;
  // per-second estimates win; from workout averages only (older watchOS), the median of the qualifying averages,
  // because the highest of many whole-workout averages is biased upward
  const fromDense = est.filter((x) => x.how !== 'average');
  if (fromDense.length) est = fromDense;
  else if (est.length) {
    const m = median(est.map((x) => x.v));
    est = [{ v: m, how: 'average' }, ...est.filter((x) => x.v !== m)];
  }
  if (est.length) {
    if (est[0].how !== 'average') est.sort((a, b) => b.v - a.v);
    const best = est[0];
    const agree = est.filter((x) => Math.abs(x.v - best.v) <= k.agreeBpm).length;
    let conf: Confidence = best.how === 'average' ? 'low' : agree >= 2 ? 'high' : 'medium';
    if (step) conf = lower(conf);
    const how = best.how === '20min' ? `${Math.round(k.friel20Frac * 100)}% of the best 20-minute heart rate of a hard effort` : best.how === 'last20' ? 'the last 20 minutes of a 30–60 minute hard effort' : 'the median average of continuous hard workouts (no per-second heart rate)';
    val = pv(best.v, best.how === '20min' ? 'best-20min' : best.how === 'last20' ? 'last-20min' : 'workout-average', `${how}; ${est.length} qualifying effort${est.length === 1 ? '' : 's'}${agree >= 2 ? `, ${agree} within ${k.agreeBpm} bpm` : ''}`, window, est.length, conf);
  } else {
    val = pv(k.lthrFallbackFrac * hrMax, 'fallback-hrmax', `no hard enough effort in the last ${k.thresholdFallbackDays} days: ${Math.round(k.lthrFallbackFrac * 100)}% of your max heart rate`, winText(k.thresholdFallbackDays, E), 0, 'low');
  }
  // cross-check against effort ratings in the same 180-day window
  const inWin = rated.filter((x) => x.day > E - k.thresholdDays && x.day <= E && Number.isFinite(x.hr) && Number.isFinite(x.effort));
  const easy = inWin.filter((x) => x.effort <= k.crossEasyRated).map((x) => x.hr);
  const hardR = inWin.filter((x) => x.effort >= k.effortHard).map((x) => x.hr);
  const fails: string[] = [];
  if (easy.length >= k.crossMinRated && quantile(easy, k.crossEasyP) >= k.easyCeilFrac * val.value) fails.push(`sessions you rated easy reach ${r0(quantile(easy, k.crossEasyP))} bpm (75th percentile), above the easy ceiling of ${r0(k.easyCeilFrac * val.value)}`);
  if (hardR.length >= k.crossMinRated && median(hardR) < k.friel20Frac * val.value) fails.push(`sessions you rated hard average ${r0(median(hardR))} bpm (median), below ${Math.round(k.friel20Frac * 100)}% of it`);
  if (fails.length) {
    val.flags = [...(val.flags ?? []), 'anchors-disagree-with-ratings'];
    val.confidence = lower(val.confidence);
    val.detail += `; your ratings disagree: ${fails.join('; ')}`;
  }
  return val;
}

/** Critical speed from best mean speeds over 3, 6 and 12 min: distance = CS·t + D′ (OLS). Exported for tests. */
export function csFit(points: { min: number; kmh: number }[]): { cs: number; dPrime: number } | null {
  const pts = points.filter((p) => p.min > 0 && p.kmh > 0);
  if (pts.length < 2) return null;
  const f = ols(pts.map((p) => [1, p.min * 60]), pts.map((p) => (p.kmh / 3.6) * p.min * 60));
  if (!f.ok) return null;
  return { cs: f.beta[1] * 3.6, dPrime: f.beta[0] };
}

export interface BestEffort {
  workoutId: number;
  day: number;
  min: number;
  value: number; // km/h or W
  hr: number;
  effort: number;
}

/** Critical speed (or threshold power) as of E, with the fallback to speed at LTHR (METHOD §2). */
export function csFrom(best: BestEffort[], steady: { day: number; kmh: number; hr: number }[], lthr: number, E: number, c: Config, kind: 'speed' | 'power' = 'speed'): PersonalValue {
  const k = c.anchors;
  const unit = kind === 'speed' ? 'km/h' : 'W';
  const attempt = (days: number) => {
    const pts: BestEffort[] = [];
    for (const m of k.csWindowsMin) {
      const xs = best.filter((b) => b.min === m && b.day > E - days && b.day <= E).sort((a, b) => b.value - a.value || a.workoutId - b.workoutId);
      if (xs.length) pts.push(xs[0]);
    }
    if (pts.length < k.csWindowsMin.length) return null;
    const f = csFit(pts.map((p) => ({ min: p.min, kmh: kind === 'speed' ? p.value : p.value * 3.6 })));
    if (!f || !(f.cs > 0) || !(f.dPrime >= 0)) return null;
    const maximal = pts.every((p) => p.effort >= k.effortHard || p.hr >= k.friel20Frac * lthr);
    return { v: kind === 'speed' ? f.cs : f.cs / 3.6, d: kind === 'speed' ? f.dPrime : f.dPrime, maximal, pts };
  };
  let r = attempt(k.thresholdDays), days = k.thresholdDays, step = 0;
  if (!r) {
    r = attempt(k.thresholdFallbackDays);
    days = k.thresholdFallbackDays;
    step = 1;
  }
  if (r) {
    const conf: Confidence = r.maximal ? 'medium' : 'low';
    return pv(r.v, kind === 'speed' ? 'critical-speed' : 'critical-power', `from your best ${k.csWindowsMin.join(', ')} minutes (${r.pts.map((p) => `${p.value.toFixed(kind === 'speed' ? 1 : 0)} ${unit}`).join(', ')})${r.maximal ? '' : ': training efforts, perhaps not maximal'}`, winText(days, E), r.pts.length, step ? lower(conf) : conf);
  }
  if (kind === 'speed') {
    const xs = steady.filter((x) => x.day > E - k.thresholdDays && x.day <= E && Number.isFinite(x.kmh) && Number.isFinite(x.hr));
    if (xs.length >= k.csMinSteadyRuns && Number.isFinite(lthr)) {
      const f = ols(xs.map((x) => [1, x.kmh]), xs.map((x) => x.hr));
      if (f.ok && f.beta[1] > 0) {
        const v = (lthr - f.beta[0]) / f.beta[1];
        if (v > 0) return pv(v, 'speed-at-lthr', `speed at your threshold heart rate from ${xs.length} steady runs`, winText(k.thresholdDays, E), xs.length, 'low');
      }
    }
  }
  return pv(NaN, 'none', kind === 'speed' ? 'no best efforts or steady runs to estimate it from: speed rules are off' : 'no cycling power data', winText(k.thresholdFallbackDays, E), 0, 'default');
}

/** Changes of more than changePct or changeBpm between consecutive checkpoints (cs: changePct only). */
export function anchorChanges(cps: { asOf: string; hrMax: number; hrRest: number; lthrRun: number; lthrCycle: number; cs: number }[], c: Config): AnchorTimeline['changes'] {
  const out: AnchorTimeline['changes'] = [];
  const keys: [keyof (typeof cps)[number], string, boolean][] = [['hrMax', 'HRmax', true], ['hrRest', 'resting HR', true], ['lthrRun', 'LTHR (run)', true], ['lthrCycle', 'LTHR (cycle)', true], ['cs', 'critical speed', false]];
  for (let i = 1; i < cps.length; i++)
    for (const [key, name, bpm] of keys) {
      const a = cps[i - 1][key] as number, b = cps[i][key] as number;
      if (!Number.isFinite(a) || !Number.isFinite(b)) continue;
      if (Math.abs(b - a) > c.anchors.changePct * Math.abs(a) || (bpm && Math.abs(b - a) > c.anchors.changeBpm)) out.push({ anchor: name, from: a, to: b, date: cps[i].asOf });
    }
  return out;
}

export interface AnchorInputs {
  sessions: Session[]; // assembled, not yet classified
  workoutsById: Map<number, RawWorkout>;
  me: Profile | undefined;
  meSource?: { dob: 'you' | 'export'; sex: 'you' | 'export' };
  rhr: { day: number; v: number }[];
  nightLow: { day: number; v: number }[];
  series: Map<number, RunSeries>;
  runDays: Map<number, number>;
  prelim: Map<number, Structure>; // run structures with a neutral easy test: continuous vs intermittent, steady
  best: BestEffort[]; // best 3/6/12-min speed per run
  bestPower: BestEffort[]; // best 3/6/12-min cycling power per ride
  firstDay: number;
  lastDay: number;
}

/** The index of the latest checkpoint dated strictly before `day` (point-in-time; review I1), else 0. Used by the
 * engine and by the validator, so both apply the same rule. */
export function checkpointIndexBefore(asOfDays: number[], day: number): number {
  let i = 0;
  for (let j = 0; j < asOfDays.length; j++) if (asOfDays[j] < day) i = j;
  return i;
}

/** The last day of the month before `day`'s month: the newest month end a session on `day` may use. */
export function prevMonthEnd(day: number): number {
  const d = new Date(day * 864e5);
  return Math.round(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 0) / 864e5);
}

/** Month ends from firstDay's month to lastDay (capped at lastDay). */
export function monthEnds(firstDay: number, lastDay: number): number[] {
  const out: number[] = [];
  const d0 = new Date(firstDay * 864e5);
  let y = d0.getUTCFullYear(), m = d0.getUTCMonth();
  for (;;) {
    const end = Math.round(Date.UTC(y, m + 1, 0) / 864e5);
    out.push(Math.min(end, lastDay));
    if (end >= lastDay) break;
    m++;
    if (m === 12) {
      m = 0;
      y++;
    }
  }
  return out;
}

/**
 * The anchors timeline. Thresholds first (they need only sessions and the neutral structures); then the final run
 * structures, which need the easy ceiling; then the easy speed of each structure, which needs both.
 */
export function buildAnchors(inp: AnchorInputs, finalStructures: (at: (day: number) => Anchors) => Map<number, Structure>, c: Config): { timeline: AnchorTimeline; structures: Map<number, Structure> } {
  const k = c.anchors;
  // the first checkpoint is the day before the data: priors only, used until the first month end has passed
  const ends = [inp.firstDay - 1, ...monthEnds(inp.firstDay, inp.lastDay)];
  // per-session inputs, computed once
  const peaks: { day: number; v: number }[] = [];
  const lthrC: Record<'run' | 'cycle', LthrCandidate[]> = { run: [], cycle: [] };
  const rated: Record<'run' | 'cycle', RatedSession[]> = { run: [], cycle: [] };
  for (const s of inp.sessions) {
    const peak = peakCandidate(s.parts, c);
    if (Number.isFinite(peak)) peaks.push({ day: s.day, v: peak });
    const sp = sportKey(s.group);
    if (sp === 'other') continue;
    const i = s.workoutIds.indexOf(s.mainWorkoutId ?? -1);
    if (i < 0) continue;
    const part = s.parts[i];
    const st = inp.prelim.get(s.workoutIds[i]);
    lthrC[sp].push({ day: s.day, min: part.min, hr20Best: part.hr20Best ?? NaN, last20: part.last20 ?? NaN, mean: part.hrAvg, effort: s.effort, continuous: st ? st.family !== 'run-walk' && st.family !== 'intervals' : true, dense: !!part.dense });
    if (Number.isFinite(s.effort)) rated[sp].push({ day: s.day, effort: s.effort, hr: s.mainHrAvg });
  }
  const steadyUnits: { day: number; kmh: number; hr: number }[] = [];
  for (const [id, st] of inp.prelim) {
    if (st.family !== 'steady') continue;
    const rs = inp.series.get(id)!;
    let hs = 0, vs = 0, n = 0;
    for (let i = 0; i < rs.L; i++)
      if (rs.speed[i] >= c.structure.split.stopKmh && Number.isFinite(rs.hr[i])) {
        hs += rs.hr[i];
        vs += rs.speed[i];
        n++;
      }
    if (n >= 600) steadyUnits.push({ day: inp.runDays.get(id)!, kmh: vs / n, hr: hs / n });
  }
  const dob = inp.me?.dob ?? null;
  const sexV = inp.me?.sex ?? null;
  const core = ends.map((E): Anchors => {
    const ds = inp.meSource?.dob ?? 'export', ss = inp.meSource?.sex ?? 'export';
    // the date of birth itself never enters the analysis (review M10): only the age it gives
    const age = dob ? pv(ageAt(dob, E), ds, ds === 'you' ? 'from the date of birth you entered' : 'from your date of birth in Health', 'profile', 1, 'high') : pv(NaN, 'none', 'no date of birth in the export', 'profile', 0, 'default');
    const sex = sexV === 'male' || sexV === 'female' ? pv<'male' | 'female' | 'unknown'>(sexV, ss, ss === 'you' ? 'as you entered it' : 'from your Health profile', 'profile', 1, 'high') : pv<'male' | 'female' | 'unknown'>('unknown', 'none', sexV === 'other' ? 'recorded as other: the neutral coefficient is used' : 'not set in the export', 'profile', 0, 'default');
    const hrMax = hrMaxFrom(peaks, age.value, E, c);
    const hrRest = hrRestFrom(inp.rhr, inp.nightLow, E, c);
    const allowAverage = true;
    const lr = lthrFrom(lthrC.run, rated.run, hrMax.value, E, c, { allowAverage });
    const lc = lthrFrom(lthrC.cycle, rated.cycle, hrMax.value, E, c, { allowAverage });
    const other = lr.source !== 'fallback-hrmax' ? { ...lr, detail: `your running value: ${lr.detail}` } : lc.source !== 'fallback-hrmax' ? { ...lc, detail: `your cycling value: ${lc.detail}` } : lr;
    const lthr = { run: lr, cycle: lc, other };
    const ceil = (l: PersonalValue): PersonalValue => ({ ...l, value: k.easyCeilFrac * l.value, source: `${l.source}×${k.easyCeilFrac}`, detail: `${Math.round(k.easyCeilFrac * 100)}% of your threshold heart rate (${r0(l.value)} bpm)` });
    const cs = csFrom(inp.best, steadyUnits, lr.value, E, c, 'speed');
    const ftp = csFrom(inp.bestPower, [], lc.value, E, c, 'power');
    return { asOf: dayToIso(E), age, sex, hrMax, hrRest, lthr, easyCeiling: { run: ceil(lr), cycle: ceil(lc), other: ceil(other) }, cs, ftp, easySpeed: {}, walkRunSplit: walkRunSplit(inp.series, inp.runDays, E, c) };
  });
  const at = (day: number) => core[checkpointIndexBefore(ends, day)];
  const structures = finalStructures(at);
  // easy speed per structure: runs below the easy ceiling for easyTimeFrac of their heart-rate seconds
  const units: { day: number; key: string; kmh: number; hr: Float64Array }[] = [];
  for (const [id, st] of structures) {
    if (st.family !== 'steady' && st.family !== 'run-walk') continue;
    const rs = inp.series.get(id)!;
    if (!rs.hrDense || rs.speed.length !== rs.L) continue;
    const day = inp.runDays.get(id)!;
    const meanOver = (keep: (i: number) => boolean) => {
      let s = 0, n = 0;
      for (let i = 0; i < rs.L; i++)
        if (keep(i) && rs.speed[i] >= c.structure.split.stopKmh) {
          s += rs.speed[i];
          n++;
        }
      return n >= 60 ? s / n : NaN;
    };
    if (st.family === 'steady') units.push({ day, key: 'steady', kmh: meanOver(() => true), hr: rs.hr });
    else {
      const mask = new Uint8Array(rs.L);
      for (const b of st.bouts) for (let i = b.a; i < Math.min(rs.L, b.b); i++) mask[i] = b.kind === 'work' ? 1 : 2;
      const key = familyKey(st);
      units.push({ day, key: `${key}:run`, kmh: meanOver((i) => mask[i] === 1), hr: rs.hr });
      units.push({ day, key: `${key}:walk`, kmh: meanOver((i) => mask[i] === 2), hr: rs.hr });
    }
  }
  core.forEach((A, ci) => {
    const E = ends[ci];
    const ceilV = A.easyCeiling.run.value;
    const easyShare = (hr: Float64Array) => {
      let n = 0, below = 0;
      for (const h of hr)
        if (Number.isFinite(h)) {
          n++;
          if (h < ceilV) below++;
        }
      return n ? below / n : 0;
    };
    const keys = [...new Set(units.filter((u) => u.day > E - k.easyFallbackDays && u.day <= E).map((u) => u.key))].sort();
    for (const key of keys) {
      const pick = (days: number) => units.filter((u) => u.key === key && u.day > E - days && u.day <= E && Number.isFinite(u.kmh) && easyShare(u.hr) >= k.easyTimeFrac);
      let xs = pick(k.easyDays), days = k.easyDays;
      if (xs.length < k.easyMinSessions) {
        xs = pick(k.easyFallbackDays);
        days = k.easyFallbackDays;
      }
      if (xs.length < k.easyMinSessions) continue;
      const v = median(xs.map((u) => u.kmh));
      const mm = /^(.*):(run|walk)$/.exec(key);
      const [fam, part] = mm ? [mm[1], mm[2]] : [key, ''];
      A.easySpeed[key] = pv(v, 'easy-runs', `median of ${xs.length} ${fam} runs${part ? ` (${part} bouts)` : ''} below your easy ceiling`, winText(days, E), xs.length, xs.length >= 2 * k.easyMinSessions && days === k.easyDays ? 'high' : 'medium');
    }
  });
  const slim = core.map((A) => ({ asOf: A.asOf, hrMax: A.hrMax.value, hrRest: A.hrRest.value, lthrRun: A.lthr.run.value, lthrCycle: A.lthr.cycle.value, cs: A.cs.value }));
  // changes are between estimates from your data: the priors checkpoint is not one
  return { timeline: { checkpoints: core, at, latest: core[core.length - 1], changes: anchorChanges(slim.slice(1), c) }, structures };
}

/** Slim checkpoints for the output. */
export const slimCheckpoints = (t: AnchorTimeline) => t.checkpoints.map((A) => ({ asOf: A.asOf, hrMax: A.hrMax.value, hrRest: A.hrRest.value, lthrRun: A.lthr.run.value, lthrCycle: A.lthr.cycle.value, cs: A.cs.value }));


/** Best 3/6/12-min mean speed of every run, with the mean heart rate over that window and the session's effort. */
export function bestEfforts(series: Map<number, RunSeries>, runDays: Map<number, number>, sessionOf: Map<number, Session>, c: Config): BestEffort[] {
  const out: BestEffort[] = [];
  for (const [id, rs] of series) {
    if (rs.speed.length !== rs.L) continue;
    for (const m of c.anchors.csWindowsMin) {
      const b = bestWindowAt(rs.effortSpeed ?? rs.speed, m * 60, true);
      if (!Number.isFinite(b.value)) continue;
      out.push({ workoutId: id, day: runDays.get(id)!, min: m, value: b.value, hr: meanWhere(rs.hr, () => true, b.start, b.start + m * 60), effort: sessionOf.get(id)?.effort ?? NaN });
    }
  }
  return out;
}

/** Best 3/6/12-min mean cycling power of every ride with power. */
export function bestCyclingPower(raw: RawData, workouts: RawWorkout[], sessionOf: Map<number, Session>, hr: HrSamples, c: Config): BestEffort[] {
  const p = c.performance;
  const pw = sorted(raw.records.CyclingPower);
  if (!pw.t.length) return [];
  const out: BestEffort[] = [];
  for (const w of workouts) {
    if (w.type !== 'Cycling' && w.type !== 'HandCycling') continue;
    if (lowerBound(pw.t, w.t2) - lowerBound(pw.t, w.t) < p.minSpeedSamples) continue;
    const g = grid(pw.t, pw.v, w.t, w.t2, (v) => v >= p.powerMin && v <= p.powerMax, p.gridGapSec);
    const h = grid(hr.t, hr.v, w.t, w.t2, (v) => v >= p.hrMin && v <= p.hrMax, p.gridGapSec);
    const s = sessionOf.get(w.id);
    for (const m of c.anchors.csWindowsMin) {
      const b = bestWindowAt(g, m * 60, false);
      if (!Number.isFinite(b.value)) continue;
      out.push({ workoutId: w.id, day: s?.day ?? 0, min: m, value: b.value, hr: meanWhere(h, () => true, b.start, b.start + m * 60), effort: s?.effort ?? NaN });
    }
  }
  return out;
}
