// One per-second series per run, built once and shared by structure detection, easy-run heart rate, anchors and
// performance: speed (Apple's running-speed samples, else the GPS route), heart rate, power and a smoothed speed.
import type { Config } from './config';
import type { RawData, RawWorkout, Series } from './types';
import { lowerBound, type HrSamples, type RunGps } from './sessions';
import { median } from './stats';

export interface RunSeries {
  workoutId: number;
  t0: number; // workout start, epoch s
  L: number; // seconds
  /** km/h per second, NaN gaps (Apple RunningSpeed when there are enough samples, else GPS × 3.6, else length 0) */
  speed: Float64Array;
  speedSource: 'samples' | 'gps' | 'none';
  hr: Float64Array; // bpm per second (watch samples held for up to gridGapSec), NaN gaps
  hrDense: boolean; // at least 4 instantaneous samples per minute
  power: Float64Array; // W per second (RunningPower), NaN gaps
  /** steps per minute per second from the watch's step counts (records up to performance.stepMaxSpanSec long), NaN
   * where no step record covers the second; length 0 when the run has none */
  cadence?: Float64Array;
  /** rolling median of speed over `structure.smoothSec` seconds (needs `smoothMinValues` finite values), else NaN */
  smooth: Float64Array;
  /** speed and power for efforts (records, best windows, peak speed, critical speed): artefacts are NaN (artefacts.ts) */
  effortSpeed?: Float64Array;
  effortPower?: Float64Array;
  /** per second of effortSpeed: 0 not suspect, 1 suspect and backed by evidence, 2 suspect and unverified (artefacts.ts) */
  effortCheck?: Uint8Array;
  artefacts?: import('./artefacts').RunArtefacts;
  /** your walk/run cadence split as of this run: learned only from runs before it (round 5, I6) */
  cadSplitSpm?: number;
}

/** Sorted (by start time) view of a record series, for slicing by time. */
export function sorted(s: Series | undefined) {
  if (!s) return { t: new Float64Array(0), v: new Float64Array(0) };
  const idx = s.t.map((_, i) => i).filter((i) => Number.isFinite(s.v[i])).sort((a, b) => s.t[a] - s.t[b] || a - b);
  return { t: Float64Array.from(idx.map((i) => s.t[i])), v: Float64Array.from(idx.map((i) => s.v[i])) };
}

/** Per-second grid over [t0, t1): each sample's value held until the next sample, at most `gapSec` seconds. */
export function grid(ts: Float64Array, vs: Float64Array, t0: number, t1: number, ok: (v: number) => boolean, gapSec: number): Float64Array {
  const L = Math.max(0, Math.floor(t1 - t0));
  const g = new Float64Array(L).fill(NaN);
  let i = Math.max(0, lowerBound(ts, t0) - 1);
  for (; i < ts.length && ts[i] < t1; i++) {
    if (!ok(vs[i])) continue;
    const a = Math.max(0, Math.floor(ts[i] - t0));
    const next = i + 1 < ts.length ? ts[i + 1] : ts[i] + gapSec;
    const b = Math.min(L, Math.floor(Math.min(next, ts[i] + gapSec) - t0));
    for (let s = a; s < b; s++) g[s] = vs[i];
  }
  return g;
}

export function meanWhere(g: Float64Array, keep: (i: number) => boolean, a = 0, b = g.length): number {
  let s = 0, n = 0;
  for (let i = a; i < b; i++)
    if (Number.isFinite(g[i]) && keep(i)) {
      s += g[i];
      n++;
    }
  return n ? s / n : NaN;
}

/** Linear interpolation across runs of NaN no longer than `maxGap` seconds (finite on both sides). */
export function interpolateGaps(v: Float64Array, maxGap: number): Float64Array {
  const out = Float64Array.from(v);
  let i = 0;
  while (i < v.length) {
    if (Number.isFinite(v[i])) {
      i++;
      continue;
    }
    let j = i;
    while (j < v.length && !Number.isFinite(v[j])) j++;
    if (i > 0 && j < v.length && j - i <= maxGap) for (let k = i; k < j; k++) out[k] = v[i - 1] + ((v[j] - v[i - 1]) * (k - i + 1)) / (j - i + 1);
    i = j;
  }
  return out;
}

/** Centred rolling median over `win` seconds, needing `minValues` finite values in the window. */
export function rollingMedian(v: Float64Array, win: number, minValues: number): Float64Array {
  const out = new Float64Array(v.length).fill(NaN);
  const h = Math.floor(win / 2);
  const buf: number[] = [];
  for (let i = 0; i < v.length; i++) {
    buf.length = 0;
    for (let j = Math.max(0, i - h); j <= Math.min(v.length - 1, i + h); j++) if (Number.isFinite(v[j])) buf.push(v[j]);
    if (buf.length >= minValues) out[i] = median(buf);
  }
  return out;
}

export function isDenseHr(hr: HrSamples, t0: number, t1: number, durationMin: number): boolean {
  const a = lowerBound(hr.t, t0), b = lowerBound(hr.t, t1 + 1);
  let inst = 0;
  for (let i = a; i < b; i++) if (hr.span[i] < 5) inst++;
  return durationMin > 0 && inst / durationMin >= 4;
}

/** The watch's short step-count records (start, end, steps), sorted by start: the per-few-seconds counts written
 * during workouts, not the phone's or the day's longer totals. */
const stepsCache = new WeakMap<RawData, Map<number, { t: Float64Array; t2: Float64Array; v: Float64Array }>>();
export function watchSteps(raw: RawData, maxSpanSec: number): { t: Float64Array; t2: Float64Array; v: Float64Array } {
  // sorted once per export and span limit (round 4, M4: runs and walking minutes both ask for it)
  const m = stepsCache.get(raw) ?? stepsCache.set(raw, new Map()).get(raw)!;
  const hit = m.get(maxSpanSec);
  if (hit && raw.records.StepCount?.t.length === (hit as { n?: number }).n) return hit;
  const r = watchStepsUncached(raw, maxSpanSec);
  m.set(maxSpanSec, Object.assign(r, { n: raw.records.StepCount?.t.length }));
  return r;
}
function watchStepsUncached(raw: RawData, maxSpanSec: number): { t: Float64Array; t2: Float64Array; v: Float64Array } {
  const s = raw.records.StepCount;
  if (!s) return { t: new Float64Array(0), t2: new Float64Array(0), v: new Float64Array(0) };
  const idx: number[] = [];
  for (let i = 0; i < s.t.length; i++) {
    const span = s.t2[i] - s.t[i];
    if (raw.sources[s.src[i]]?.isWatch && Number.isFinite(s.v[i]) && s.v[i] >= 0 && span > 0 && span <= maxSpanSec) idx.push(i);
  }
  idx.sort((a, b) => s.t[a] - s.t[b] || a - b);
  return { t: Float64Array.from(idx.map((i) => s.t[i])), t2: Float64Array.from(idx.map((i) => s.t2[i])), v: Float64Array.from(idx.map((i) => s.v[i])) };
}

/** Steps per minute on the 1-s grid over [t0, t1): each record's steps spread evenly over the seconds it covers. */
export function cadenceGrid(st: { t: Float64Array; t2: Float64Array; v: Float64Array }, t0: number, t1: number): Float64Array {
  const L = Math.max(0, Math.floor(t1 - t0));
  const steps = new Float64Array(L), cover = new Float64Array(L);
  let any = false;
  for (let i = Math.max(0, lowerBound(st.t, t0 - 120)); i < st.t.length && st.t[i] < t1; i++) {
    const a = st.t[i] - t0, b = st.t2[i] - t0, rate = st.v[i] / (b - a);
    if (b <= 0) continue;
    for (let s = Math.max(0, Math.floor(a)); s < Math.min(L, Math.ceil(b)); s++) {
      const o = Math.min(b, s + 1) - Math.max(a, s);
      if (o <= 0) continue;
      steps[s] += rate * o;
      cover[s] += o;
      any = true;
    }
  }
  if (!any) return new Float64Array(0);
  const out = new Float64Array(L).fill(NaN);
  for (let s = 0; s < L; s++) if (cover[s] >= 0.5) out[s] = (steps[s] / cover[s]) * 60;
  return out;
}

/** Centred rolling mean over `win` seconds, needing half the window finite. */
export function rollingMean(v: Float64Array, win: number): Float64Array {
  const out = new Float64Array(v.length).fill(NaN);
  const h = Math.floor(win / 2);
  for (let i = 0; i < v.length; i++) {
    let s = 0, n = 0;
    for (let j = Math.max(0, i - h); j <= Math.min(v.length - 1, i + h); j++) if (Number.isFinite(v[j])) (s += v[j], n++);
    if (n >= Math.max(1, Math.floor((2 * h + 1) / 2))) out[i] = s / n;
  }
  return out;
}

/**
 * Running seconds (review round 3, I3): moving seconds where you were running rather than walking. Where the watch
 * counted steps, the smoothed cadence decides (at or above performance.runCadenceSpm), so a slow uphill stretch of
 * running still counts; elsewhere the smoothed speed at or above your walk/run split decides.
 */
export function runningMask(rs: RunSeries, splitKmh: number, stopKmh: number, c: Config): Uint8Array {
  const L = rs.L;
  const out = new Uint8Array(L);
  if (rs.speed.length !== L) return out;
  const sm = rs.smooth.length === L ? rs.smooth : rs.speed;
  const cad = rs.cadence?.length === L ? rollingMean(rs.cadence, c.performance.cadenceSmoothSec) : null;
  for (let i = 0; i < L; i++) {
    if (!(rs.speed[i] >= stopKmh)) continue;
    if (cad && Number.isFinite(cad[i])) out[i] = cad[i] >= (rs.cadSplitSpm ?? c.performance.runCadenceSpm) ? 1 : 0;
    else out[i] = (Number.isFinite(sm[i]) ? sm[i] : rs.speed[i]) >= splitKmh ? 1 : 0;
  }
  return out;
}

/**
 * Your walk/run cadence split (round 4, M5): slow runners and run–walkers often run at 130–145 steps per minute, so a
 * fixed 140 would call their running "walking". From the 10-s cadence of every run's moving seconds: the low point
 * between the walking peak (below cadenceSplit.walkPeakMaxSpm) and the running peak; with no walking peak, below the
 * running peak by cadenceSplit.belowRunPeakSpm but never above runCadenceSpm; bounded to [minSpm, maxSpm]; with too few seconds, runCadenceSpm.
 */
export function cadenceSplit(series: Map<number, RunSeries>, c: Config): { value: number; source: 'yours' | 'default'; walkPeak: number; runPeak: number } {
  const h = cadenceHist(c);
  for (const [, rs] of [...series].sort((a, b) => a[0] - b[0])) h.add(rs);
  return h.split();
}

/**
 * The split as of each run, learned only from the runs before it (round 5, I6: point in time, as the anchors are), so
 * a new block of runs never rewrites earlier runs' running seconds, metrics or evidence. Sets rs.cadSplitSpm and
 * returns the split after the last run (what the Data page shows).
 */
export function cadenceSplitsInTime(series: Map<number, RunSeries>, c: Config): ReturnType<typeof cadenceSplit> {
  const h = cadenceHist(c);
  for (const [, rs] of [...series].sort((a, b) => a[1].t0 - b[1].t0 || a[0] - b[0])) {
    // round 6, M5: until the earlier runs hold cadenceSplit.minSec, the run's own cadence joins them (it is known when
    // the run happens, so this is still point in time): a run–walker's first runs are split at their own valley, not
    // at the 140 spm default
    if (h.enough()) rs.cadSplitSpm = h.split().value;
    else {
      const t = h.copy();
      t.add(rs);
      rs.cadSplitSpm = t.split().value;
    }
    h.add(rs);
  }
  return h.split();
}

function cadenceHist(c: Config, from?: { hist: Float64Array; n: number }) {
  const k = c.performance.cadenceSplit, fb = { value: c.performance.runCadenceSpm, source: 'default' as const, walkPeak: NaN, runPeak: NaN };
  const lo = 60, hi = 240, B = Math.ceil((hi - lo) / k.binSpm);
  const hist = from ? Float64Array.from(from.hist) : new Float64Array(B);
  let n = from?.n ?? 0;
  const add = (rs: RunSeries) => {
    if (rs.cadence?.length !== rs.L || rs.speed.length !== rs.L) return;
    const cad = rollingMean(rs.cadence, c.performance.cadenceSmoothSec);
    for (let i = 0; i < rs.L; i++) {
      if (!(rs.speed[i] >= c.structure.split.stopKmh) || !Number.isFinite(cad[i]) || cad[i] < lo || cad[i] >= hi) continue;
      hist[Math.floor((cad[i] - lo) / k.binSpm)]++;
      n++;
    }
  };
  const split = (): ReturnType<typeof cadenceSplit> => {
    if (n < k.minSec) return fb;
    const sm = Float64Array.from(hist, (_, i) => (hist[i - 1] ?? 0) + hist[i] + (hist[i + 1] ?? 0));
    const spm = (i: number) => lo + (i + 0.5) * k.binSpm;
    const peaks: number[] = [];
    for (let i = 0; i < B; i++) if (sm[i] > 0 && sm[i] >= (sm[i - 1] ?? 0) && sm[i] > (sm[i + 1] ?? 0) && sm[i] / (3 * n) >= k.minPeakShare) peaks.push(i);
    if (!peaks.length) return fb;
    const run = peaks.filter((i) => spm(i) >= k.walkPeakMaxSpm).sort((a, b) => sm[b] - sm[a] || a - b)[0];
    if (run === undefined) return fb;
    const walk = peaks.filter((i) => spm(i) < k.walkPeakMaxSpm && spm(run) - spm(i) >= k.minPeakGapSpm).sort((a, b) => sm[b] - sm[a] || a - b)[0];
    let v: number;
    // no walking peak: only ever lowered from the default (a slow runner), never raised
    if (walk === undefined) v = Math.min(c.performance.runCadenceSpm, spm(run) - k.belowRunPeakSpm);
    else {
      let m = walk;
      for (let i = walk; i <= run; i++) if (sm[i] < sm[m]) m = i;
      v = lo + m * k.binSpm; // the valley's lower edge
    }
    v = Math.max(k.minSpm, Math.min(k.maxSpm, v));
    return { value: v, source: v === c.performance.runCadenceSpm ? 'default' : 'yours', walkPeak: walk === undefined ? NaN : spm(walk), runPeak: spm(run) };
  };
  return { add, split, enough: () => n >= k.minSec, copy: () => cadenceHist(c, { hist, n }) };
}

/**
 * Running seconds for heart-rate ratios (efficiency, decoupling): heart rate lags a change of pace by tens of seconds,
 * so the first performance.hrLagSec seconds of running, at the start and after a walk or stop of at least
 * hrLagMinWalkSec, are left out
 * (in a run–walk the low heart rate at the start of each run bout would otherwise flatter efficiency).
 */
export function hrLagMask(running: Uint8Array, c: Config): Uint8Array {
  const out = Uint8Array.from(running);
  const { hrLagSec, hrLagMinWalkSec } = c.performance;
  // the start of the run lags just as much (round 4, M6)
  const first = running.indexOf(1);
  if (first >= 0) for (let k = first; k < Math.min(running.length, first + hrLagSec); k++) out[k] = 0;
  for (let i = 0; i < running.length; i++) {
    if (running[i]) continue;
    let j = i;
    while (j < running.length && !running[j]) j++;
    if (j - i >= hrLagMinWalkSec) for (let k = j; k < Math.min(running.length, j + hrLagSec); k++) out[k] = 0;
    i = j - 1;
  }
  return out;
}

export function buildRunSeries(raw: RawData, workouts: RawWorkout[], hr: HrSamples, gps: Map<number, RunGps>, c: Config): Map<number, RunSeries> {
  const p = c.performance;
  const steps = watchSteps(raw, p.stepMaxSpanSec);
  const sp = sorted(raw.records.RunningSpeed);
  const pw = sorted(raw.records.RunningPower);
  const okSpeed = (v: number) => v >= 0 && v <= p.maxKmh;
  const okHr = (v: number) => v >= p.hrMin && v <= p.hrMax;
  const okPower = (v: number) => v >= p.powerMin && v <= p.powerMax;
  const out = new Map<number, RunSeries>();
  for (const w of workouts) {
    if (w.type !== 'Running') continue;
    const t0 = w.t, t1 = w.t2, L = Math.max(0, Math.floor(t1 - t0));
    const i0 = lowerBound(sp.t, t0), i1 = lowerBound(sp.t, t1);
    const nSamples = i1 - i0;
    // the watch's samples only when they are dense: some workouts carry one sample every ~5 minutes, which on the
    // 1-second grid left a 108-minute run with 4 "moving" minutes (review B3); those use the GPS route instead
    const gaps: number[] = [];
    for (let i = i0 + 1; i < i1; i++) gaps.push(sp.t[i] - sp.t[i - 1]);
    const dense = gaps.length > 0 && median(gaps) <= p.maxSpeedSampleGapSec;
    let speed: Float64Array = new Float64Array(0);
    let speedSource: RunSeries['speedSource'] = 'none';
    if (nSamples >= p.minSpeedSamples && (dense || !gps.has(w.id))) {
      speed = grid(sp.t, sp.v, t0, t1, okSpeed, p.gridGapSec);
      speedSource = 'samples';
    } else if (gps.has(w.id)) {
      const g = gps.get(w.id)!;
      speed = new Float64Array(L).fill(NaN);
      for (let i = 0; i < L; i++) {
        const j = Math.floor(t0 + i - g.t0);
        const v = j >= 0 && j < g.speed.length ? g.speed[j] * 3.6 : NaN;
        if (okSpeed(v)) speed[i] = v;
      }
      speedSource = 'gps';
    }
    out.set(w.id, {
      workoutId: w.id,
      t0,
      L,
      speed,
      speedSource,
      hr: grid(hr.t, hr.v, t0, t1, okHr, p.gridGapSec),
      hrDense: isDenseHr(hr, t0, t1, w.durationMin),
      power: grid(pw.t, pw.v, t0, t1, okPower, p.gridGapSec),
      cadence: cadenceGrid(steps, t0, t1),
      smooth: speed.length ? rollingMedian(interpolateGaps(speed, c.structure.interpGapSec), c.structure.smoothSec, c.structure.smoothMinValues) : new Float64Array(0),
    });
  }
  return out;
}

/** Best mean over a window of `sec` seconds and where it starts; NaN seconds count as 0 (`zeroGaps`) or are skipped. */
export function bestWindowAt(g: Float64Array, sec: number, zeroGaps: boolean, minCover = 0.8): { value: number; start: number } {
  if (g.length < sec) return { value: NaN, start: -1 };
  let s = 0, n = 0, best = NaN, start = -1;
  for (let i = 0; i < g.length; i++) {
    const x = g[i];
    if (Number.isFinite(x)) {
      s += x;
      n++;
    }
    if (i >= sec) {
      const y = g[i - sec];
      if (Number.isFinite(y)) {
        s -= y;
        n--;
      }
    }
    if (i >= sec - 1 && n >= minCover * sec) {
      const m = zeroGaps ? s / sec : s / n;
      if (!(m <= best)) {
        best = m;
        start = i - sec + 1;
      }
    }
  }
  return { value: best, start };
}

/** Per-second cycling power as a series (speed = power in W), for structure detection on rides with power. */
export function buildPowerSeries(raw: RawData, workouts: RawWorkout[], hr: HrSamples, c: Config): Map<number, RunSeries> {
  const p = c.performance;
  const pw = sorted(raw.records.CyclingPower);
  const out = new Map<number, RunSeries>();
  if (!pw.t.length) return out;
  for (const w of workouts) {
    if (w.type !== 'Cycling' && w.type !== 'HandCycling') continue;
    if (lowerBound(pw.t, w.t2) - lowerBound(pw.t, w.t) < p.minSpeedSamples) continue;
    const g = grid(pw.t, pw.v, w.t, w.t2, (v) => v >= 0 && v <= p.powerMax, p.gridGapSec);
    out.set(w.id, {
      workoutId: w.id,
      t0: w.t,
      L: g.length,
      speed: g,
      speedSource: 'samples',
      hr: grid(hr.t, hr.v, w.t, w.t2, (v) => v >= p.hrMin && v <= p.hrMax, p.gridGapSec),
      hrDense: isDenseHr(hr, w.t, w.t2, w.durationMin),
      power: g,
      cadence: new Float64Array(0),
      smooth: rollingMedian(interpolateGaps(g, c.structure.interpGapSec), c.structure.smoothSec, c.structure.smoothMinValues),
    });
  }
  return out;
}
