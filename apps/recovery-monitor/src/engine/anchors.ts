// Personal anchors: every value the rules are scaled by, learned from this person's own data with a stated source,
// window and confidence. Phase 1: the walk/run split speed.
import type { Config } from './config';
import type { PersonalValue } from './types';
import type { RunSeries } from './runseries';
import { dayToIso } from './time';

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
  // the walking peak is the highest peak below walkPeakMaxKmh that has a running peak clearly above it (a slow
  // jogger's running peak can itself sit below walkPeakMaxKmh, so the highest low peak alone is not enough)
  const runAbove = (w: number) => peaks.filter((b) => b > w && centre(b) >= k.minPeakRatio * centre(w)).sort(byHeight)[0];
  const walkPeak = peaks.filter((b) => centre(b) < k.walkPeakMaxKmh && runAbove(b) !== undefined).sort(byHeight)[0];
  const runPeak = walkPeak === undefined ? undefined : runAbove(walkPeak);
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
