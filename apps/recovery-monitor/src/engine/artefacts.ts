// Artefact rejection for the speed and power behind records, best efforts and peak speed (config
// performance.artefact). A watch's running-speed samples can jump from walking to 30+ km/h for a few seconds; one such
// spike made a 100 m "record". Four deterministic checks, all in config:
//  1. acceleration: a sample whose change from the last accepted sample needs more than maxAccelMs2 is rejected,
//     unless the new level holds (mutually consistent samples) for acceptAfterSec;
//  2. a personal ceiling: ceilingMult × your best sustained 400 m–1 km speed (the ceilingRank-th best of your earlier
//     runs, from at least ceilingMinRuns runs, GPS not contradicting it), else defaultCeilingKmh;
//  3. GPS: where the run has a route, a sample far above the route's speed over the same seconds is rejected;
//  4. excursion: the samples next to a rejected span that are still well above the surrounding speed go with it.
// Rejected seconds are NaN in the effort series, so no best-effort window spans them; running power is dropped on the
// same seconds and above a personal power ceiling. Records are also checked across distances (performance.ts).
import type { Config } from './config';
import type { RunSeries } from './runseries';
import { lowerBound, type RunGps } from './sessions';
import { median } from './stats';

export type ArtefactReason = 'accel' | 'ceiling' | 'gps' | 'excursion' | 'power';

export interface RunArtefacts {
  rejectedSec: number;
  reasons: Record<ArtefactReason, number>; // seconds by first reason
  ceilingKmh: number;
  ceilingSource: 'personal' | 'default';
}

export interface ArtefactSummary {
  runs: number; // runs with at least one rejected second
  seconds: number;
  reasons: Record<ArtefactReason, number>;
  /** records replaced because a shorter distance implied a speed far above the next distance's record */
  recordsInconsistent: number;
}

const zeroReasons = (): Record<ArtefactReason, number> => ({ accel: 0, ceiling: 0, gps: 0, excursion: 0, power: 0 });

/** The run's own speed samples (time from the run start, km/h), or its per-second GPS values. */
function samplesOf(rs: RunSeries, sampleT: Float64Array, sampleV: Float64Array, maxKmh: number): { t: number[]; v: number[] } {
  const t: number[] = [], v: number[] = [];
  if (rs.speedSource === 'samples') {
    const a = lowerBound(sampleT, rs.t0), b = lowerBound(sampleT, rs.t0 + rs.L);
    for (let i = a; i < b; i++)
      if (sampleV[i] >= 0 && sampleV[i] <= maxKmh) {
        t.push(sampleT[i] - rs.t0);
        v.push(sampleV[i]);
      }
  } else
    for (let i = 0; i < rs.speed.length; i++)
      if (Number.isFinite(rs.speed[i])) {
        t.push(i);
        v.push(rs.speed[i]);
      }
  return { t, v };
}

/** The route's speed (km/h) on the run's grid, NaN where there is none. */
export function gpsOnGrid(rs: RunSeries, g: RunGps | undefined): Float64Array | null {
  if (!g) return null;
  const out = new Float64Array(rs.L).fill(NaN);
  for (let i = 0; i < rs.L; i++) {
    const j = Math.floor(rs.t0 + i - g.t0);
    if (j >= 0 && j < g.speed.length && Number.isFinite(g.speed[j])) out[i] = g.speed[j] * 3.6;
  }
  return out;
}

/** Which samples are artefacts, with the first reason for each (null = kept). Exported for tests. */
export function flagSamples(t: number[], v: number[], ceilingKmh: number, gpsKmh: Float64Array | null, c: Config): (ArtefactReason | null)[] {
  const k = c.performance.artefact;
  const n = t.length;
  const why: (ArtefactReason | null)[] = new Array(n).fill(null);
  // 2. ceiling, 3. GPS
  // the route's fastest second within ±gpsWinSec/2 (the route is smoothed and lags a change of pace, so the sample is
  // compared with the highest nearby route speed, not the mean)
  const gpsMean = (s: number) => {
    if (!gpsKmh) return NaN;
    let mx = -Infinity, m = 0;
    for (let i = Math.max(0, Math.floor(s - k.gpsWinSec / 2)); i <= Math.min(gpsKmh.length - 1, Math.floor(s + k.gpsWinSec / 2)); i++)
      if (Number.isFinite(gpsKmh[i])) {
        mx = Math.max(mx, gpsKmh[i]);
        m++;
      }
    return m >= k.gpsWinSec / 2 ? mx : NaN;
  };
  for (let i = 0; i < n; i++) {
    if (v[i] > ceilingKmh) why[i] = 'ceiling';
    else {
      const g = gpsMean(t[i]);
      if (Number.isFinite(g) && v[i] > g * k.gpsMaxRatio && v[i] - g > k.gpsMinDiffKmh) why[i] = 'gps';
    }
  }
  // 1. acceleration against the last accepted sample; a new level that holds for acceptAfterSec is accepted
  let ref = -1;
  for (let i = 0; i < n; i++) {
    if (why[i]) continue;
    if (ref < 0) {
      ref = i;
      continue;
    }
    const dt = Math.max(1, t[i] - t[ref]);
    if (Math.abs(v[i] - v[ref]) / 3.6 / dt <= k.maxAccelMs2) {
      ref = i;
      continue;
    }
    // does a consistent new level start here and hold?
    let j = i, last = i;
    while (j + 1 < n && !why[j + 1] && Math.abs(v[j + 1] - v[j]) / 3.6 / Math.max(1, t[j + 1] - t[j]) <= k.maxAccelMs2) {
      j++;
      last = j;
    }
    if (t[last] - t[i] >= k.acceptAfterSec) {
      ref = i; // a real change of pace (or the reference was the artefact)
      continue;
    }
    for (let x = i; x <= last; x++) why[x] = 'accel';
    i = last;
  }
  // 4. excursion: grow each physically implausible span (ceiling or acceleration) over neighbours still well above the
  // surrounding kept speed, at most excursionMaxSec each side (a real interval rep next to a GPS mismatch is kept)
  const kept = (i: number) => !why[i];
  const implausible = (i: number) => why[i] === 'ceiling' || why[i] === 'accel';
  const context = (a: number, b: number) => {
    const xs: number[] = [];
    for (let i = 0; i < n; i++) if (kept(i) && (i < a || i > b) && t[i] >= t[a] - k.excursionContextSec && t[i] <= t[b] + k.excursionContextSec) xs.push(v[i]);
    return xs.length ? median(xs) : NaN;
  };
  const high = (x: number, ctx: number) => Number.isFinite(ctx) && x > ctx * k.excursionRatio && x - ctx > k.excursionMinDiffKmh;
  for (let i = 0; i < n; i++) {
    if (kept(i) || (i > 0 && !kept(i - 1))) continue;
    let b = i;
    while (b + 1 < n && !kept(b + 1)) b++;
    let span = false;
    for (let x = i; x <= b; x++) span ||= implausible(x);
    if (!span) {
      i = b;
      continue;
    }
    let a = i;
    const ta = t[a], tb = t[b];
    const ctx = context(a, b);
    for (;;) {
      let grew = false;
      if (a > 0 && kept(a - 1) && ta - t[a - 1] <= k.excursionMaxSec && high(v[a - 1], ctx)) {
        why[--a] = 'excursion';
        grew = true;
      }
      if (b + 1 < n && kept(b + 1) && t[b + 1] - tb <= k.excursionMaxSec && high(v[b + 1], ctx)) {
        why[++b] = 'excursion';
        grew = true;
      }
      if (!grew) break;
    }
    i = b;
  }
  return why;
}

/** The per-second effort series: each second takes the sample that holds it (as on the speed grid); seconds held by a
 * rejected sample are NaN. */
function effortGrid(rs: RunSeries, t: number[], why: (ArtefactReason | null)[], reasons: Record<ArtefactReason, number>, gapSec: number): Float64Array {
  const out = Float64Array.from(rs.speed);
  if (rs.speedSource !== 'samples') {
    for (let i = 0; i < t.length; i++)
      if (why[i]) {
        out[t[i]] = NaN;
        reasons[why[i]!]++;
      }
    return out;
  }
  for (let i = 0; i < t.length; i++) {
    if (!why[i]) continue;
    const a = Math.max(0, Math.floor(t[i]));
    const next = i + 1 < t.length ? t[i + 1] : t[i] + gapSec;
    const b = Math.min(rs.L, Math.floor(Math.min(next, t[i] + gapSec)));
    for (let s = a; s < b; s++)
      if (Number.isFinite(out[s])) {
        out[s] = NaN;
        reasons[why[i]!]++;
      }
  }
  return out;
}

/** Fastest window covering `meters` in a per-second speed series (NaN breaks a window), with its seconds. */
export function fastestWindow(speed: Float64Array, meters: number, floorKmh: number): { sec: number; a: number; b: number } {
  let best = { sec: Infinity, a: -1, b: -1 };
  let a = 0, dist = 0;
  for (let b = 0; b < speed.length; b++) {
    const v = speed[b];
    if (!(v >= floorKmh)) {
      a = b + 1;
      dist = 0;
      continue;
    }
    dist += v / 3.6;
    while (a < b && dist - speed[a] / 3.6 >= meters) {
      dist -= speed[a] / 3.6;
      a++;
    }
    if (dist >= meters) {
      const sec = b - a + 1 - (dist - meters) / (speed[b] / 3.6);
      if (sec < best.sec) best = { sec, a, b };
    }
  }
  return best;
}

/**
 * Cleans every run's speed and power for efforts, in date order, so each run's personal ceiling comes only from runs
 * before it. Sets `rs.effortSpeed`, `rs.effortPower` and `rs.artefacts`; returns the summary for the analysis.
 */
export function cleanEffortSeries(series: Map<number, RunSeries>, runDays: Map<number, number>, sampleT: Float64Array, sampleV: Float64Array, gps: Map<number, RunGps>, c: Config): Omit<ArtefactSummary, 'recordsInconsistent'> {
  const k = c.performance.artefact, p = c.performance;
  const ids = [...series.keys()].filter((id) => series.get(id)!.speed.length === series.get(id)!.L).sort((x, y) => runDays.get(x)! - runDays.get(y)! || series.get(x)!.t0 - series.get(y)!.t0 || x - y);
  const efforts: { day: number; kmh: number }[] = []; // confirmed 400 m–1 km speeds of earlier runs
  const powers: { day: number; w: number }[] = []; // confirmed best 5-min power of earlier runs
  const sum = { runs: 0, seconds: 0, reasons: zeroReasons() };
  const rank = (xs: number[], r: number) => [...xs].sort((a, b) => b - a)[Math.min(r, xs.length) - 1];
  for (const id of ids) {
    const rs = series.get(id)!;
    const day = runDays.get(id)!;
    const earlier = efforts.filter((e) => e.day < day);
    const runsWith = new Set(earlier.map((e) => e.day)).size;
    const personal = runsWith >= k.ceilingMinRuns ? Math.min(p.maxKmh, k.ceilingMult * rank(earlier.map((e) => e.kmh), k.ceilingRank)) : NaN;
    const ceilingKmh = Number.isFinite(personal) ? personal : k.defaultCeilingKmh;
    const g = gpsOnGrid(rs, gps.get(id));
    const { t, v } = samplesOf(rs, sampleT, sampleV, p.maxKmh);
    const why = flagSamples(t, v, ceilingKmh, rs.speedSource === 'samples' ? g : null, c);
    const reasons = zeroReasons();
    const effortSpeed = effortGrid(rs, t, why, reasons, p.gridGapSec);
    // power: dropped where speed was rejected, and above the personal power ceiling
    const earlierP = powers.filter((x) => x.day < day).map((x) => x.w);
    const pCeil = earlierP.length >= k.ceilingMinRuns ? k.powerCeilMult * rank(earlierP, k.ceilingRank) : p.powerMax;
    const effortPower = Float64Array.from(rs.power);
    for (let i = 0; i < effortPower.length; i++) {
      if (!Number.isFinite(effortPower[i])) continue;
      if (i < effortSpeed.length && Number.isFinite(rs.speed[i]) && !Number.isFinite(effortSpeed[i])) effortPower[i] = NaN;
      else if (effortPower[i] > pCeil) {
        effortPower[i] = NaN;
        reasons.power++;
      }
    }
    const rejectedSec = reasons.accel + reasons.ceiling + reasons.gps + reasons.excursion;
    rs.effortSpeed = effortSpeed;
    rs.effortPower = effortPower;
    rs.artefacts = { rejectedSec, reasons, ceilingKmh, ceilingSource: Number.isFinite(personal) ? 'personal' : 'default' };
    if (rejectedSec + reasons.power > 0) sum.runs++;
    sum.seconds += rejectedSec;
    for (const r of Object.keys(reasons) as ArtefactReason[]) sum.reasons[r] += reasons[r];
    // this run's confirmed efforts, for later runs' ceilings: the best of the ceiling distances, GPS not contradicting
    let best = NaN;
    for (const m of k.ceilingFromM) {
      const w = fastestWindow(effortSpeed, m, c.performance.recordMinKmh);
      if (!Number.isFinite(w.sec)) continue;
      const kmh = (m / w.sec) * 3.6;
      if (g) {
        let gs = 0, gn = 0;
        for (let i = w.a; i <= w.b; i++) if (Number.isFinite(g[i])) (gs += g[i], gn++);
        if (gn >= 0.8 * (w.b - w.a + 1) && kmh > (gs / gn) * k.gpsMaxRatio) continue;
      }
      if (!(kmh <= best)) best = kmh;
    }
    if (Number.isFinite(best)) efforts.push({ day, kmh: best });
    let bp = NaN;
    for (let a = 0, s = 0, n = 0, i = 0; i < effortPower.length; i++) {
      if (Number.isFinite(effortPower[i])) (s += effortPower[i], n++);
      if (i - a + 1 > 300) {
        if (Number.isFinite(effortPower[a])) (s -= effortPower[a], n--);
        a++;
      }
      if (i - a + 1 === 300 && n >= 240 && !(s / n <= bp)) bp = s / n;
    }
    if (Number.isFinite(bp)) powers.push({ day, w: bp });
  }
  return sum;
}

/**
 * Records across distances (review B1): from the longest distance down, a distance's record may not imply a speed of
 * more than consistencyRatio × the next longer distance's record speed; an inconsistent candidate is skipped for the
 * next best. `cands` holds every run's best time per distance. Returns the chosen candidate per distance.
 */
export function consistentRecords<T extends { meters: number; sec: number }>(cands: Map<number, T[]>, ratio: number): { chosen: Map<number, T>; dropped: number } {
  const chosen = new Map<number, T>();
  let dropped = 0;
  const ms = [...cands.keys()].sort((a, b) => b - a);
  let nextKmh = NaN;
  for (const m of ms) {
    const xs = [...cands.get(m)!].sort((a, b) => a.sec - b.sec);
    let pick: T | undefined;
    for (const x of xs) {
      const kmh = (x.meters / x.sec) * 3.6;
      if (Number.isFinite(nextKmh) && kmh > ratio * nextKmh) {
        dropped++;
        continue;
      }
      pick = x;
      break;
    }
    if (pick) {
      chosen.set(m, pick);
      nextKmh = (pick.meters / pick.sec) * 3.6;
    }
  }
  return { chosen, dropped };
}
