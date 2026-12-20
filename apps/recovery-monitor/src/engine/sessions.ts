// Sessions, personal reference values and the hard / long / hard+long / easy classification.
import type { Config } from './config';
import type { RawData, RawWorkout, Session, SessionClass } from './types';
import { dayToIso, localDay, localHour } from './time';
import { median, quantile } from './stats';
import { perSecondSpeed } from './parse/gpx';

export interface HrSamples {
  t: Float64Array;
  v: Float64Array;
  span: Float64Array; // end - start in seconds (0 for instantaneous samples)
}

export function watchHr(raw: RawData): HrSamples {
  const s = raw.records.HeartRate;
  const idx: number[] = [];
  for (let i = 0; i < s.t.length; i++) if (raw.sources[s.src[i]]?.isWatch && Number.isFinite(s.v[i])) idx.push(i);
  idx.sort((a, b) => s.t[a] - s.t[b] || a - b);
  return {
    t: Float64Array.from(idx.map((i) => s.t[i])),
    v: Float64Array.from(idx.map((i) => s.v[i])),
    span: Float64Array.from(idx.map((i) => s.t2[i] - s.t[i])),
  };
}

export function lowerBound(a: Float64Array | number[], x: number): number {
  let lo = 0, hi = a.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (a[m] < x) lo = m + 1;
    else hi = m;
  }
  return lo;
}

export interface RunGps {
  workoutId: number;
  t0: number;
  speed: Float64Array; // smoothed m/s per second
  distKm: number;
}

function smooth5(v: Float64Array): Float64Array {
  const out = new Float64Array(v.length).fill(NaN);
  for (let i = 0; i < v.length; i++) {
    let s = 0, n = 0;
    for (let j = Math.max(0, i - 2); j <= Math.min(v.length - 1, i + 2); j++)
      if (Number.isFinite(v[j])) {
        s += v[j];
        n++;
      }
    if (n >= 3) out[i] = s / n;
  }
  return out;
}

export function runGps(raw: RawData, workouts: RawWorkout[]): Map<number, RunGps> {
  const out = new Map<number, RunGps>();
  for (const w of workouts) {
    if (w.type !== 'Running' || !w.route) continue;
    const r = raw.routes[w.route];
    if (!r || r.t.length < 10) continue;
    const ps = perSecondSpeed(r);
    out.set(w.id, { workoutId: w.id, t0: ps.t0, speed: smooth5(ps.v), distKm: ps.distM / 1000 });
  }
  return out;
}

export function trimpRate(hr: number, rest: number, max: number, c: Config): number {
  const x = Math.min(1, Math.max(0, (hr - rest) / (max - rest)));
  return x * c.trimp.a * Math.exp(c.trimp.maleCoeff * x);
}

export interface Refs {
  hrMax: number;
  hrRest: number;
  fastKmh: number;
  homeTz: string | null;
  hrMaxNote: string;
}

export function buildSessions(
  raw: RawData,
  workouts: RawWorkout[],
  hr: HrSamples,
  gps: Map<number, RunGps>,
  c: Config,
  homeTz: string | null,
): { sessions: Session[]; refs: Refs } {
  // 1. merge workouts into sessions
  const groups: RawWorkout[][] = [];
  let end = -Infinity;
  for (const w of workouts) {
    if (groups.length && w.t - end < c.sessions.mergeGapMin * 60) {
      groups[groups.length - 1].push(w);
      end = Math.max(end, w.t2);
    } else {
      groups.push([w]);
      end = w.t2;
    }
  }

  // 2. reference values
  const peaks = groups.map((g) => Math.max(...g.map((w) => (Number.isFinite(w.hrMax) ? w.hrMax : -Infinity)))).filter((x) => x > 0);
  const sortedPeaks = [...peaks].sort((a, b) => b - a);
  const rank = Math.min(c.refs.hrMaxRank, sortedPeaks.length);
  const hrMax = sortedPeaks.length ? sortedPeaks[rank - 1] : NaN;
  const rhr = raw.records.RestingHeartRate;
  const rhrVals = rhr.v.filter((v, i) => Number.isFinite(v) && raw.sources[rhr.src[i]]?.isWatch);
  const hrRest = rhrVals.length ? median(rhrVals) : 60;
  const moving: number[] = [];
  for (const g of gps.values()) for (const v of g.speed) if (Number.isFinite(v) && v >= c.refs.movingSpeedMs) moving.push(v);
  const fastMs = moving.length ? quantile(moving, c.refs.fastSpeedQuantile) : NaN;
  const refs: Refs = {
    hrMax,
    hrRest,
    fastKmh: fastMs * 3.6,
    homeTz,
    hrMaxNote: `${rank === 1 ? 'highest' : rank === 2 ? 'second-highest' : `rank ${rank}`} session peak of ${sortedPeaks.length}`,
  };

  // 3. per-session metrics
  const sessions: Session[] = groups.map((g, id) => {
    const runs = g.filter((w) => w.type === 'Running');
    const runMin = runs.reduce((s, w) => s + w.durationMin, 0);
    const withHr = runs.filter((w) => Number.isFinite(w.hrAvg));
    const wsum = withHr.reduce((s, w) => s + w.durationMin, 0);
    const runHrAvg = wsum > 0 ? withHr.reduce((s, w) => s + w.hrAvg * w.durationMin, 0) / wsum : NaN;
    const main = [...withHr].sort((a, b) => b.durationMin - a.durationMin || a.id - b.id)[0];
    const runHrMax = withHr.length ? Math.max(...withHr.map((w) => w.hrMax)) : NaN;
    let runKm = 0, fastSec = 0, best60 = NaN;
    const movingAll: number[] = [];
    for (const w of runs) {
      const gp = gps.get(w.id);
      // GPS distance unless it is clearly broken (e.g. an indoor run with a static route)
      const gpsOk = gp && (!Number.isFinite(w.distKm) || gp.distKm >= 0.5 * w.distKm);
      if (gp && !gpsOk && Number.isFinite(w.distKm)) runKm += w.distKm;
      if (gp) {
        if (gpsOk) runKm += gp.distKm;
        const v = gp.speed;
        let bout = 0;
        for (let i = 0; i <= v.length; i++) {
          const fast = i < v.length && Number.isFinite(v[i]) && v[i] >= fastMs;
          if (fast) bout++;
          else {
            if (bout >= c.refs.fastBoutSec) fastSec += bout;
            bout = 0;
          }
          if (i < v.length && Number.isFinite(v[i]) && v[i] >= c.refs.movingSpeedMs) movingAll.push(v[i]);
        }
        let s = 0, n = 0;
        for (let i = 0; i < v.length; i++) {
          s += Number.isFinite(v[i]) ? v[i] : 0;
          n += Number.isFinite(v[i]) ? 1 : 0;
          if (i >= 60) {
            s -= Number.isFinite(v[i - 60]) ? v[i - 60] : 0;
            n -= Number.isFinite(v[i - 60]) ? 1 : 0;
          }
          if (i >= 59 && n >= 50) best60 = Number.isFinite(best60) ? Math.max(best60, s / n) : s / n;
        }
      } else if (Number.isFinite(w.distKm)) runKm += w.distKm;
    }
    // heart-rate mode, TRIMP and minutes above thresholds
    let trimp = 0, trimpSource: Session['trimpSource'] = 'none', hrMode: Session['hrMode'] = 'none';
    const minAbove: Record<string, number> = {};
    const fracs = [0.75, 0.8, 0.85, 0.9];
    let denseAll = true, anyHr = false;
    for (const w of g) {
      const a = lowerBound(hr.t, w.t), b = lowerBound(hr.t, w.t2 + 1);
      const n = b - a;
      const inst = n > 0 ? Array.from(hr.span.subarray(a, b)).filter((x) => x < 5).length : 0;
      const dense = w.durationMin > 0 && inst / w.durationMin >= 4;
      if (dense) {
        anyHr = true;
        for (let i = a; i < b; i++) {
          const dt = Math.min(i + 1 < b ? hr.t[i + 1] - hr.t[i] : 5, 30) / 60;
          trimp += dt * trimpRate(hr.v[i], hrRest, hrMax, c);
          if (w.type === 'Running')
            for (const f of fracs) if (hr.v[i] >= f * hrMax) minAbove[`p${Math.round(f * 100)}`] = (minAbove[`p${Math.round(f * 100)}`] || 0) + dt;
        }
      } else {
        if (w.type === 'Running' || Number.isFinite(w.hrAvg)) denseAll = false;
        if (Number.isFinite(w.hrAvg)) {
          anyHr = true;
          trimp += w.durationMin * trimpRate(w.hrAvg, hrRest, hrMax, c);
        }
      }
    }
    if (anyHr) {
      trimpSource = denseAll ? 'samples' : 'workout-average';
      hrMode = denseAll ? 'dense' : 'averaged';
    }
    if (hrMode !== 'dense') for (const k of Object.keys(minAbove)) delete minAbove[k];
    const first = g[0];
    const wx = runs.find((w) => Number.isFinite(w.tempC)) ?? g.find((w) => Number.isFinite(w.tempC));
    const hour = localHour(first.t, first.off);
    const day = localDay(first.t, first.off);
    return {
      id,
      day,
      date: dayToIso(day),
      start: first.t,
      off: first.off,
      startHour: hour,
      evening: hour >= c.sessions.eveningHour,
      types: [...new Set(g.map((w) => w.type))],
      workoutIds: g.map((w) => w.id),
      totalMin: g.reduce((s, w) => s + w.durationMin, 0),
      runMin,
      runKm,
      runHrAvg,
      mainHrAvg: main ? main.hrAvg : NaN,
      runHrMax,
      fastMin: fastSec / 60,
      best60Kmh: best60 * 3.6,
      medMovingKmh: movingAll.length ? median(movingAll) * 3.6 : NaN,
      trimp,
      trimpSource,
      minAbove,
      hrMode,
      tempC: wx ? wx.tempC : NaN,
      humidity: wx ? wx.humidity : NaN,
      typMin: NaN,
      typKm: NaN,
      crit: { sustained: false, repeated: false, longByTime: false, longByDist: false, longAbs: false },
      cls: 'other' as SessionClass,
      excluded: false,
    };
  });

  // 4. typical run length (median of previous running sessions in the window) and classification
  const runSessions = sessions.filter((s) => s.runMin >= c.sessions.minRunMin);
  for (const s of sessions) {
    if (s.runMin < c.sessions.minRunMin) {
      s.cls = 'other';
      continue;
    }
    const prev = runSessions.filter((p) => p.day < s.day && p.day >= s.day - c.refs.typicalWindowDays);
    const pool = prev.length >= c.refs.typicalMinSessions ? prev : runSessions.filter((p) => p.day < s.day);
    s.typMin = pool.length ? median(pool.map((p) => p.runMin)) : NaN;
    const kms = pool.map((p) => p.runKm).filter((x) => x > 0);
    s.typKm = kms.length ? median(kms) : NaN;
    if (!Number.isFinite(s.runHrMax)) {
      s.cls = 'run-nodata';
      continue;
    }
    const k = c.classify;
    s.crit.sustained = Number.isFinite(s.mainHrAvg) && s.mainHrAvg >= k.sustainedHrFrac * hrMax && s.runMin >= k.sustainedMinMin;
    s.crit.repeated = s.runHrMax >= k.repeatedPeakFrac * hrMax && s.fastMin >= k.repeatedFastMin;
    s.crit.longByTime = Number.isFinite(s.typMin) && s.runMin >= k.longRel * s.typMin && s.runMin >= k.longMinMin;
    s.crit.longByDist = Number.isFinite(s.typKm) && s.runKm >= k.longRel * s.typKm && s.runKm >= k.longMinKm;
    s.crit.longAbs = s.runMin >= k.longAbsMin;
    const hard = s.crit.sustained || s.crit.repeated;
    const long = s.crit.longByTime || s.crit.longByDist || s.crit.longAbs;
    s.cls = hard && long ? 'hard+long' : hard ? 'hard' : long ? 'long' : 'easy';
  }
  return { sessions, refs };
}

export const DEMANDING: SessionClass[] = ['hard', 'hard+long', 'long'];
