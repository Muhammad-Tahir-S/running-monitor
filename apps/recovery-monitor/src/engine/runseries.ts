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
  /** rolling median of speed over `structure.smoothSec` seconds (needs `smoothMinValues` finite values), else NaN */
  smooth: Float64Array;
  /** speed and power for efforts (records, best windows, peak speed, critical speed): artefacts are NaN (artefacts.ts) */
  effortSpeed?: Float64Array;
  effortPower?: Float64Array;
  artefacts?: import('./artefacts').RunArtefacts;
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

export function buildRunSeries(raw: RawData, workouts: RawWorkout[], hr: HrSamples, gps: Map<number, RunGps>, c: Config): Map<number, RunSeries> {
  const p = c.performance;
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
      smooth: rollingMedian(interpolateGaps(g, c.structure.interpGapSec), c.structure.smoothSec, c.structure.smoothMinValues),
    });
  }
  return out;
}
