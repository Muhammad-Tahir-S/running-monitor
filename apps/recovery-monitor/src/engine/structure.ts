// Structure detection: is a session steady, progressive, variable, a run–walk (and which pattern) or intervals?
// Bouts come from the watch's interval steps when they show a work/recovery pattern, otherwise from speed segmented
// at the person's walk/run split. Stops (below the stop speed) are neither bouts nor moving time.
import type { Config } from './config';
import type { RawWorkout } from './types';
import { runningMask, type RunSeries } from './runseries';
import { mean, median, sd } from './stats';

export type StructureFamily = 'steady' | 'progressive' | 'variable' | 'run-walk' | 'intervals' | 'race' | 'unknown';

export interface Bout {
  a: number; // first second (from workout start)
  b: number; // end second, exclusive
  kind: 'work' | 'recovery';
  kmh: number; // mean speed over its moving seconds
  hr: number; // mean heart rate
  hrMin: number; // lowest heart rate
}

export interface Structure {
  family: StructureFamily;
  pattern: string | null; // 'run-walk 4:1' | 'intervals medium' | null
  workMin: number; // median of the middle work bouts (NaN if continuous)
  recMin: number;
  reps: number; // number of work bouts
  recKind?: 'walk' | 'jog'; // intervals: recoveries below the walk/run split are walks
  hrDrop?: number; // intermittent: work HR minus the lowest HR of the following recovery, mean over middle bouts
  bouts: Bout[]; // all bouts after merging, warm-up and cool-down included
  cv30: number; // CV of 30-s mean speed over moving seconds (walking included)
  trendPct: number; // (mean speed of last third − first third) / first third × 100
  source: 'steps' | 'speed' | 'none';
  splitKmh: number;
}

/** 1.4826 × MAD / median: a coefficient of variation that one odd bout cannot move much. */
export function robustCv(xs: number[]): number {
  const m = median(xs);
  return m > 0 ? (1.4826 * median(xs.map((x) => Math.abs(x - m)))) / m : NaN;
}

/** "4", "4.5": minutes rounded to the nearest `step`, integers without a decimal. */
export function roundTo(m: number, step: number): string {
  const r = Math.round(m / step) * step;
  return Math.abs(r - Math.round(r)) < 1e-9 ? String(Math.round(r)) : r.toFixed(1);
}

function boutStats(s: RunSeries, a: number, b: number, stopKmh: number) {
  let vs = 0, vn = 0, hs = 0, hn = 0, hmin = Infinity;
  const has = s.speed.length === s.L;
  for (let i = a; i < b; i++) {
    const v = has ? s.speed[i] : NaN;
    if (Number.isFinite(v) && v >= stopKmh) {
      vs += v;
      vn++;
    }
    const h = s.hr[i];
    if (Number.isFinite(h)) {
      hs += h;
      hn++;
      if (h < hmin) hmin = h;
    }
  }
  return { kmh: vn ? vs / vn : NaN, hr: hn ? hs / hn : NaN, hrMin: hn ? hmin : NaN };
}

/** Bouts from the watch's interval steps: a step is work when clearly faster than its neighbours (or, without speed,
 * when its heart rate is higher than theirs). */
function boutsFromSteps(s: RunSeries, w: RawWorkout, c: Config, stop: number): Bout[] | null {
  const k = c.structure;
  const steps = w.steps.filter((x) => x.durationMin >= 0.25 && x.durationMin < 0.9 * w.durationMin).sort((x, y) => x.t - y.t);
  if (steps.length < k.minSteps) return null;
  const stats = steps.map((x) => {
    const a = Math.max(0, Math.floor(x.t - s.t0)), b = Math.min(s.L, Math.max(a, Math.floor(x.t2 - s.t0)));
    const g = boutStats(s, a, b, stop);
    return { a, b, kmh: Number.isFinite(x.speedKmh) ? x.speedKmh : g.kmh, hr: Number.isFinite(x.hrAvg) ? x.hrAvg : g.hr, hrMin: Number.isFinite(x.hrMin) ? x.hrMin : g.hrMin };
  });
  return stats.map((x, i) => {
    const nb = [stats[i - 1], stats[i + 1]].filter(Boolean);
    const nbV = median(nb.map((y) => y.kmh).filter(Number.isFinite));
    const nbH = mean(nb.map((y) => y.hr).filter(Number.isFinite));
    const work = Number.isFinite(x.kmh) && Number.isFinite(nbV) ? x.kmh >= k.minBoutSpeedRatio * nbV : Number.isFinite(x.hr) && Number.isFinite(nbH) && x.hr > nbH;
    return { a: x.a, b: x.b, kind: work ? 'work' : 'recovery', kmh: x.kmh, hr: x.hr, hrMin: x.hrMin } as Bout;
  });
}

/** Bouts from speed: seconds at or above the split are work, between the stop speed and the split recovery, below the
 * stop speed stopped (skipped: they neither form a bout nor break one). */
function boutsFromSpeed(s: RunSeries, splitKmh: number, stop: number): Bout[] {
  const out: Bout[] = [];
  let cur: { kind: Bout['kind']; a: number; b: number } | null = null;
  for (let i = 0; i < s.L; i++) {
    const v = s.smooth[i];
    if (!(v >= stop)) continue;
    const kind: Bout['kind'] = v >= splitKmh ? 'work' : 'recovery';
    if (cur && cur.kind === kind) cur.b = i + 1;
    else {
      if (cur) out.push({ ...cur, kmh: NaN, hr: NaN, hrMin: NaN });
      cur = { kind, a: i, b: i + 1 };
    }
  }
  if (cur) out.push({ ...cur, kmh: NaN, hr: NaN, hrMin: NaN });
  return out;
}

/** Drop bouts shorter than minBoutSec (their seconds join the neighbours), then merge neighbours of the same kind. */
function mergeBouts(bouts: Bout[], minSec: number): Bout[] {
  const kept = bouts.filter((x) => x.b - x.a >= minSec);
  const out: Bout[] = [];
  for (const x of kept) {
    const last = out[out.length - 1];
    if (last && last.kind === x.kind) last.b = x.b;
    else out.push({ ...x });
  }
  // contiguous: a dropped bout's seconds go to the bout before it
  for (let i = 0; i + 1 < out.length; i++) out[i].b = out[i + 1].a;
  return out;
}

/** `stopAt`: the stop threshold (km/h; for cycling power, W). Defaults to structure.split.stopKmh. */
export function detectStructure(s: RunSeries, w: RawWorkout, splitKmh: number, workIsEasy: (bout: Bout) => boolean, c: Config, stopAt?: number): Structure {
  const k = c.structure;
  const stop = stopAt ?? k.split.stopKmh;
  const hasSpeed = s.speedSource !== 'none' && s.speed.length === s.L;
  const base = { cv30: NaN, trendPct: NaN, splitKmh };
  // continuous statistics on the core of the run: leading and trailing walking (warm-up, cool-down) left out
  const continuousStats = (bouts: Bout[]) => {
    if (!hasSpeed) return { cv30: NaN, trendPct: NaN, monotone: false };
    let a = 0, b = s.L;
    const firstWork = bouts.findIndex((x) => x.kind === 'work');
    const lastWork = bouts.length - 1 - [...bouts].reverse().findIndex((x) => x.kind === 'work');
    if (firstWork >= 0) {
      a = bouts[firstWork].a;
      b = bouts[lastWork].b;
    }
    // running seconds only (review B3, round 3 I3: cadence where the watch counted steps, else smoothed speed at or
    // above the split): a walk break or a stop at a crossing inside a steady run must not make it look variable or
    // progressive. Rides (power) use every moving second.
    const mask = stopAt === undefined && Number.isFinite(splitKmh) ? runningMask(s, splitKmh, stop, c) : null;
    const runningAt = (i: number) => (mask ? mask[i] === 1 : s.speed[i] >= stop);
    const bins: number[] = [];
    for (let x = a; x < b; x += k.steadyBinSec) {
      let sum = 0, n = 0;
      for (let i = x; i < Math.min(b, x + k.steadyBinSec); i++)
        if (runningAt(i)) {
          sum += s.speed[i];
          n++;
        }
      if (n >= k.steadyBinMinSec) bins.push(sum / n);
    }
    const cv30 = bins.length >= 4 ? sd(bins) / mean(bins) : NaN;
    // the trend leaves out the first warmupMin minutes (most runs start slower), and must be monotone: the middle
    // third lies between the first and the last (a fast middle is variable, not progressive)
    const a2 = Math.min(b, a + Math.max(0, Math.min(k.warmupMin * 60, Math.floor((b - a) / 4))));
    const third = Math.floor((b - a2) / 3);
    const m = (x: number, y: number) => {
      let sum = 0, n = 0;
      for (let i = x; i < y; i++)
        if (runningAt(i)) {
          sum += s.speed[i];
          n++;
        }
      return n ? sum / n : NaN;
    };
    const f = m(a2, a2 + third), mid = m(a2 + third, b - third), l = m(b - third, b);
    const trendPct = f > 0 && Number.isFinite(l) ? ((l - f) / f) * 100 : NaN;
    const monotone = Number.isFinite(mid) && (trendPct >= 0 ? mid >= f * (1 - k.monotoneTolPct / 100) && mid <= l * (1 + k.monotoneTolPct / 100) : mid <= f * (1 + k.monotoneTolPct / 100) && mid >= l * (1 - k.monotoneTolPct / 100));
    return { cv30, trendPct, monotone };
  };

  let bouts: Bout[] | null = null;
  let source: Structure['source'] = 'none';
  const intermittentOf = (bs: Bout[], src: Structure['source']) => {
    const merged = mergeBouts(bs, k.minBoutSec).map((x) => {
      if (src === 'speed' || !Number.isFinite(x.kmh) || !Number.isFinite(x.hr)) {
        const g = boutStats(s, x.a, x.b, stop);
        return { ...x, kmh: Number.isFinite(x.kmh) && src === 'steps' ? x.kmh : g.kmh, hr: Number.isFinite(x.hr) && src === 'steps' ? x.hr : g.hr, hrMin: Number.isFinite(x.hrMin) && src === 'steps' ? x.hrMin : g.hrMin };
      }
      return x;
    });
    const middle = merged.length >= 5 ? merged.slice(1, -1) : merged;
    const work = merged.filter((x) => x.kind === 'work'), rec = merged.filter((x) => x.kind === 'recovery');
    let mWork = middle.filter((x) => x.kind === 'work'), mRec = middle.filter((x) => x.kind === 'recovery');
    if (mWork.length < 2) mWork = work;
    if (mRec.length < 1) mRec = rec;
    const dur = (x: Bout) => (x.b - x.a) / 60;
    const cvWork = mWork.length >= 2 ? robustCv(mWork.map(dur)) : 0;
    const contrast = src !== 'speed' || median(work.map((x) => x.kmh).filter(Number.isFinite)) >= k.minBoutSpeedRatio * median(rec.map((x) => x.kmh).filter(Number.isFinite));
    const medW = median(mWork.map(dur));
    // regular work bouts: within ±regularTol of the middle median; the first and last work bout also count when longer
    // by at most edgeExtraMaxMin, because a warm-up or cool-down at running speed merges into them (a long continuous
    // run before a few walk breaks is not a warm-up)
    const edge = new Set([work[0], work[work.length - 1]]);
    const isRegular = (x: Bout) => Math.abs(dur(x) - medW) <= k.regularTol * medW || (merged.length >= 5 && edge.has(x) && dur(x) > medW && dur(x) - medW <= k.edgeExtraMaxMin);
    const regular = work.filter(isRegular).length;
    const ok = work.length >= k.minWorkBouts && regular >= k.minWorkBouts && rec.length >= k.minRecBouts && cvWork <= k.maxWorkCv && contrast;
    return { merged, ok, mWork, mRec, work };
  };

  if (w.steps?.length) {
    const fromSteps = boutsFromSteps(s, w, c, stop);
    if (fromSteps) {
      const r = intermittentOf(fromSteps, 'steps');
      if (r.ok) {
        bouts = r.merged;
        source = 'steps';
      }
    }
  }
  let speedBouts: Bout[] = [];
  if (!bouts && hasSpeed) {
    speedBouts = boutsFromSpeed(s, splitKmh, stop);
    const r = intermittentOf(speedBouts, 'speed');
    if (r.ok) bouts = r.merged;
    source = 'speed';
  }
  if (!bouts && source === 'none') return { family: 'unknown', pattern: null, workMin: NaN, recMin: NaN, reps: 0, bouts: [], ...base, source: 'none' };

  if (bouts) {
    const r = intermittentOf(bouts, source === 'steps' ? 'steps' : 'speed');
    const dur = (x: Bout) => (x.b - x.a) / 60;
    const workMin = median(r.mWork.map(dur)), recMin = median(r.mRec.map(dur));
    // the median work bout, as one bout: time-weighted means over the middle work bouts
    const wsec = r.mWork.reduce((t, x) => t + (x.b - x.a), 0) || 1;
    const medianWork: Bout = {
      a: r.mWork[0].a,
      b: r.mWork[r.mWork.length - 1].b,
      kind: 'work',
      kmh: r.mWork.reduce((t, x) => t + (Number.isFinite(x.kmh) ? x.kmh * (x.b - x.a) : 0), 0) / wsec || NaN,
      hr: r.mWork.some((x) => Number.isFinite(x.hr)) ? mean(r.mWork.map((x) => x.hr)) : NaN,
      hrMin: NaN,
    };
    const drops: number[] = [];
    r.merged.forEach((x, i) => {
      const next = r.merged[i + 1];
      if (i > 0 && x.kind === 'work' && next && next.kind === 'recovery' && i + 1 < r.merged.length - 1 && Number.isFinite(x.hr) && Number.isFinite(next.hrMin)) drops.push(x.hr - next.hrMin);
    });
    const cs = continuousStats(r.merged);
    const easy = workIsEasy(medianWork);
    const recKmh = median(r.mRec.map((x) => x.kmh).filter(Number.isFinite));
    const repClass = workMin < k.shortMaxMin ? 'short' : workMin > k.longMinMin ? 'long' : 'medium';
    return {
      family: easy ? 'run-walk' : 'intervals',
      pattern: easy ? `run-walk ${roundTo(workMin, k.roundMin)}:${roundTo(recMin, k.roundMin)}` : `intervals ${repClass}`,
      workMin,
      recMin,
      reps: r.work.length,
      ...(easy ? {} : { recKind: (Number.isFinite(recKmh) && recKmh >= splitKmh ? 'jog' : 'walk') as 'walk' | 'jog' }),
      hrDrop: drops.length ? mean(drops) : NaN,
      bouts: r.merged,
      cv30: cs.cv30,
      trendPct: cs.trendPct,
      source,
      splitKmh,
    };
  }
  // continuous
  const merged = mergeBouts(speedBouts, k.minBoutSec);
  const cs = continuousStats(merged);
  let moving = 0, covered = 0;
  for (let i = 0; i < s.L; i++) {
    if (s.smooth[i] >= stop) moving++;
    if (Number.isFinite(s.speed[i])) covered++;
  }
  let family: StructureFamily;
  // too little speed data to tell (sparse samples, no route): unknown, not "variable" (review B3)
  if (covered < k.minSpeedCover * s.L) family = 'unknown';
  else if (moving / 60 < k.minSteadyMin) family = 'variable';
  else if (Math.abs(cs.trendPct) > k.progressivePct && cs.monotone) family = 'progressive';
  else if (cs.cv30 <= k.steadyCv) family = 'steady';
  else family = 'variable';
  return { family, pattern: null, workMin: NaN, recMin: NaN, reps: merged.filter((x) => x.kind === 'work').length, bouts: merged.map((x) => ({ ...x, ...boutStats(s, x.a, x.b, stop) })), cv30: cs.cv30, trendPct: cs.trendPct, source: 'speed', splitKmh };
}

/** The structure's family key for comparisons: the run–walk or interval pattern, else the family. */
export const familyKey = (st: Pick<Structure, 'family' | 'pattern'>) => (st.family === 'run-walk' && st.pattern ? st.pattern : st.family);
