// Sessions, personal reference values and the hard / long / hard+long / easy classification.
import type { Config } from './config';
import type { RawData, RawWorkout, Session, SessionClass } from './types';
import { dayToIso, localDay, localHour } from './time';
import { median, quantile } from './stats';
import { perSecondSpeed } from './parse/gpx';
import { groupOf, hasDistance, isTraining, type ActivityGroup } from './activity';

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
  return x * c.trimp.a * Math.exp(c.trimp.b * x);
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

  // effort scores: Apple writes one per workout with the workout's own start time; your rating beats the estimate
  const effortIndex = (type: string) => {
    const r = raw.records[type];
    if (!r) return [] as [number, number][];
    return r.t.map((t, i) => [t, r.v[i]] as [number, number]).filter(([, v]) => Number.isFinite(v)).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  };
  const userEff = effortIndex('WorkoutEffortScore'), estEff = effortIndex('EstimatedWorkoutEffortScore');
  const effortFor = (w: RawWorkout): { v: number; src: 'you' | 'apple' | 'none' } => {
    const find = (arr: [number, number][]) => {
      let lo = 0, hi = arr.length;
      while (lo < hi) {
        const m = (lo + hi) >> 1;
        if (arr[m][0] < w.t - 120) lo = m + 1;
        else hi = m;
      }
      let best = NaN;
      for (let i = lo; i < arr.length && arr[i][0] <= w.t2; i++) best = Number.isFinite(best) ? Math.max(best, arr[i][1]) : arr[i][1];
      return best;
    };
    const u = find(userEff);
    if (Number.isFinite(u)) return { v: u, src: 'you' };
    const e = find(estEff);
    return Number.isFinite(e) ? { v: e, src: 'apple' } : { v: NaN, src: 'none' };
  };

  // 3. per-session metrics
  /** Apple's average and peak heart rate, or, when a workout has dense samples but no such statistic, the same
   * figures from the samples (time-weighted, as for TRIMP). */
  const withHrStats = (w: RawWorkout): RawWorkout => {
    if (Number.isFinite(w.hrAvg)) return w;
    const a = lowerBound(hr.t, w.t), b = lowerBound(hr.t, w.t2 + 1);
    const inst = Array.from(hr.span.subarray(a, b)).filter((x) => x < 5).length;
    if (!(w.durationMin > 0 && inst / w.durationMin >= 4)) return w;
    let sum = 0, tot = 0, peak = -Infinity;
    for (let i = a; i < b; i++) {
      const dt = Math.min(i + 1 < b ? hr.t[i + 1] - hr.t[i] : 5, 30);
      sum += hr.v[i] * dt;
      tot += dt;
      peak = Math.max(peak, hr.v[i]);
    }
    return tot > 0 ? { ...w, hrAvg: sum / tot, hrMax: peak } : w;
  };
  const sessions: Session[] = groups.map((g0, id) => {
    const g = g0.map(withHrStats);
    const runs = g.filter((w) => w.type === 'Running');
    const runMin = runs.reduce((s, w) => s + w.durationMin, 0);
    const withHr = runs.filter((w) => Number.isFinite(w.hrAvg));
    const wsum = withHr.reduce((s, w) => s + w.durationMin, 0);
    const runHrAvg = wsum > 0 ? withHr.reduce((s, w) => s + w.hrAvg * w.durationMin, 0) / wsum : NaN;
    const main = [...withHr].sort((a, b) => b.durationMin - a.durationMin || a.id - b.id)[0];
    const runHrMax = withHr.length ? Math.max(...withHr.map((w) => w.hrMax)) : NaN;
    let runKm = 0, fastSec = 0, best60 = NaN;
    const movingAll: number[] = [];
    const partFast = new Map<number, number>();
    const partMoving = new Map<number, number>();
    const partKm = new Map<number, number>();
    for (const w of g) {
      if (w.type === 'Running' || !gps.has(w.id)) continue;
      const mv = Array.from(gps.get(w.id)!.speed).filter((v) => Number.isFinite(v) && v >= c.refs.movingSpeedMs);
      if (mv.length >= 60) partMoving.set(w.id, median(mv) * 3.6);
    }
    for (const w of runs) {
      const fastBefore = fastSec, movBefore = movingAll.length, kmBefore = runKm;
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
      partFast.set(w.id, (fastSec - fastBefore) / 60);
      partKm.set(w.id, runKm - kmBefore);
      const mv = movingAll.slice(movBefore);
      if (mv.length >= 60) partMoving.set(w.id, median(mv) * 3.6);
    }
    // heart-rate mode, TRIMP and minutes above thresholds
    let trimp = 0, trimpSource: Session['trimpSource'] = 'none', hrMode: Session['hrMode'] = 'none';
    const minAbove: Record<string, number> = {};
    const fracs = [0.75, 0.8, 0.85, 0.9];
    let denseAll = true, anyHr = false, anyDense = false;
    const hists = new Map<number, number[]>();
    const partTrimp = new Map<number, number>();
    for (const w of g) {
      const a = lowerBound(hr.t, w.t), b = lowerBound(hr.t, w.t2 + 1);
      const n = b - a;
      const inst = n > 0 ? Array.from(hr.span.subarray(a, b)).filter((x) => x < 5).length : 0;
      const dense = w.durationMin > 0 && inst / w.durationMin >= 4;
      if (dense) {
        anyHr = true;
        anyDense = true;
        const secs = new Map<number, number>();
        let tr = 0;
        for (let i = a; i < b; i++) {
          const dt = Math.min(i + 1 < b ? hr.t[i + 1] - hr.t[i] : 5, 30) / 60;
          const bpm = Math.round(hr.v[i]);
          secs.set(bpm, (secs.get(bpm) || 0) + dt * 60);
          const add = dt * trimpRate(hr.v[i], hrRest, hrMax, c);
          trimp += add;
          tr += add;
          if (groupOf(w.type) !== 'recovery')
            for (const f of fracs) if (hr.v[i] >= f * hrMax) minAbove[`p${Math.round(f * 100)}`] = (minAbove[`p${Math.round(f * 100)}`] || 0) + dt;
        }
        partTrimp.set(w.id, tr);
        if (secs.size) {
          const ks = [...secs.keys()].sort((x, y) => x - y);
          const h = [ks[0]];
          for (let bpm = ks[0]; bpm <= ks[ks.length - 1]; bpm++) h.push(Math.round(secs.get(bpm) || 0));
          hists.set(w.id, h);
        }
      } else {
        if (w.type === 'Running' || Number.isFinite(w.hrAvg)) denseAll = false;
        if (Number.isFinite(w.hrAvg)) {
          anyHr = true;
          trimp += w.durationMin * trimpRate(w.hrAvg, hrRest, hrMax, c);
          partTrimp.set(w.id, w.durationMin * trimpRate(w.hrAvg, hrRest, hrMax, c));
        }
      }
    }
    if (anyHr) {
      trimpSource = denseAll ? 'samples' : anyDense ? 'mixed' : 'workout-average';
      hrMode = denseAll ? 'dense' : 'averaged';
    }
    // minutes above thresholds come from the parts with dense samples only; in a mixed session they are a lower
    // bound, which is still enough for the intensity criterion to fire
    // dominant activity group and its own minutes, distance and heart rate
    const effs = new Map(g.map((w) => [w.id, effortFor(w)]));
    const mins = new Map<ActivityGroup, number>();
    for (const w of g) {
      const gr = groupOf(w.type);
      if (isTraining(gr)) mins.set(gr, (mins.get(gr) || 0) + w.durationMin);
    }
    const ranked = [...mins.entries()].sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0]));
    const group: ActivityGroup = ranked.length ? ranked[0][0] : g.some((w) => groupOf(w.type) === 'walk') ? 'walk' : g.some((w) => groupOf(w.type) === 'other') ? 'other' : 'recovery';
    const gw = g.filter((w) => groupOf(w.type) === group);
    const gwHr = gw.filter((w) => Number.isFinite(w.hrAvg));
    const groupMain = [...gwHr].sort((x, y) => y.durationMin - x.durationMin || x.id - y.id)[0];
    // runs use the GPS-checked running figures; other run-group types (track and field, wheelchair run pace) add theirs
    const runOther = gw.filter((w) => w.type !== 'Running');
    const otherKm = runOther.map((w) => w.distKm).filter(Number.isFinite);
    const groupMin = group === 'run' ? runMin + runOther.reduce((s2, w) => s2 + w.durationMin, 0) : gw.reduce((s2, w) => s2 + w.durationMin, 0);
    const gKm = gw.map((w) => w.distKm).filter(Number.isFinite);
    const groupKm = group === 'run' ? runKm + otherKm.reduce((x, y) => x + y, 0) : gKm.length ? gKm.reduce((x, y) => x + y, 0) : NaN;
    const mainRun = main ?? [...runOther.filter((w) => Number.isFinite(w.hrAvg))].sort((x, y) => y.durationMin - x.durationMin || x.id - y.id)[0];
    const effList = g.filter((w) => groupOf(w.type) !== 'recovery').map((w) => effs.get(w.id)!).filter((e) => e.src !== 'none');
    const effBest = effList.sort((x, y) => (x.src === y.src ? y.v - x.v : x.src === 'you' ? -1 : 1))[0];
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
      group,
      groupMin,
      groupKm,
      groupHrMax: gwHr.length ? Math.max(...gwHr.map((w) => w.hrMax)) : NaN,
      effort: effBest ? Math.max(...effList.filter((e) => e.src === effBest.src).map((e) => e.v)) : NaN,
      effortSource: effBest ? effBest.src : 'none',
      workoutIds: g.map((w) => w.id),
      totalMin: g.reduce((s, w) => s + w.durationMin, 0),
      runMin,
      runKm,
      runHrAvg,
      mainHrAvg: group === 'run' ? (mainRun ? mainRun.hrAvg : NaN) : groupMain ? groupMain.hrAvg : NaN,
      mainMin: group === 'run' ? (mainRun ? mainRun.durationMin : NaN) : groupMain ? groupMain.durationMin : NaN,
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
      crit: { sustained: false, repeated: false, intensity: false, effort: false, longByTime: false, longByDist: false, longAbs: false },
      parts: g.map((w) => ({
        type: w.type,
        min: w.durationMin,
        km: w.type === 'Running' ? partKm.get(w.id) ?? NaN : w.distKm,
        hrAvg: w.hrAvg,
        hrMax: w.hrMax,
        movingKmh: partMoving.get(w.id) ?? NaN,
        fastMin: partFast.get(w.id) ?? 0,
        effort: effs.get(w.id)!.v,
        trimp: partTrimp.get(w.id) ?? NaN,
        hrHist: hists.get(w.id) ?? [],
      })),
      cls: 'other' as SessionClass,
      counts: true,
      excluded: false,
    };
  });

  // 4. typical length per activity group (median of that group's previous sessions) and classification.
  // Runs keep their speed-based criterion; every group can be hard by sustained heart rate, time at high heart
  // rate, or effort score, and long against its own typical time and distance.
  const k = c.classify;
  const trainingSessions = sessions.filter((s) => s.group !== 'recovery' && s.groupMin >= c.sessions.minRunMin);
  for (const s of sessions) {
    if (s.group === 'recovery' || s.groupMin < c.sessions.minRunMin) {
      s.cls = 'other';
      continue;
    }
    const same = trainingSessions.filter((p) => p.group === s.group && p.day < s.day);
    const prev = same.filter((p) => p.day >= s.day - c.refs.typicalWindowDays);
    const pool = prev.length >= c.refs.typicalMinSessions ? prev : same;
    s.typMin = pool.length ? median(pool.map((p) => p.groupMin)) : NaN;
    const kms = pool.map((p) => p.groupKm).filter((x) => x > 0);
    s.typKm = hasDistance(s.group) && kms.length ? median(kms) : NaN;
    const hasHr = Number.isFinite(s.groupHrMax) || Number.isFinite(s.mainHrAvg);
    if (!hasHr && !Number.isFinite(s.effort)) {
      s.cls = s.group === 'walk' ? 'other' : 'nodata';
      continue;
    }
    s.crit.sustained = Number.isFinite(s.mainHrAvg) && s.mainHrAvg >= k.sustainedHrFrac * hrMax && s.mainMin >= k.sustainedMinMin;
    s.crit.repeated = s.group === 'run' && s.runHrMax >= k.repeatedPeakFrac * hrMax && s.fastMin >= k.repeatedFastMin;
    s.crit.intensity = (s.minAbove[`p${Math.round(k.intensityFrac * 100)}`] ?? 0) >= k.intensityMin;
    s.crit.effort = Number.isFinite(s.effort) && s.effort >= k.effortHard;
    const minKm = s.group === 'run' ? k.longMinKm : k.longMinKmByGroup[s.group];
    const absMin = s.group === 'run' ? k.longAbsMin : k.longAbsMinByGroup[s.group];
    // walks are long only by distance or absolute time (an hour's stroll is not a long session)
    s.crit.longByTime = s.group !== 'walk' && Number.isFinite(s.typMin) && s.groupMin >= k.longRel * s.typMin && s.groupMin >= k.longMinMin;
    s.crit.longByDist = minKm !== undefined && Number.isFinite(s.typKm) && s.groupKm >= k.longRel * s.typKm && s.groupKm >= minKm;
    s.crit.longAbs = absMin !== undefined && s.groupMin >= absMin;
    const hard = s.crit.sustained || s.crit.repeated || s.crit.intensity || s.crit.effort;
    const long = s.crit.longByTime || s.crit.longByDist || s.crit.longAbs;
    s.cls = hard && long ? 'hard+long' : hard ? 'hard' : long ? 'long' : s.group === 'walk' ? 'other' : 'easy';
  }
  return { sessions, refs };
}

export const DEMANDING: SessionClass[] = ['hard', 'hard+long', 'long'];

/** Training load of a session: TRIMP of every part except yoga, stretching and cooldowns, which are never load.
 * The one definition used by the weekly, monthly and 7-day/28-day load figures. */
export function trainingLoad(s: Session): number {
  if (!s.parts?.length) return Number.isFinite(s.trimp) && s.group !== 'recovery' ? s.trimp : 0;
  let t = 0;
  for (const p of s.parts) if (groupOf(p.type) !== 'recovery' && Number.isFinite(p.trimp)) t += p.trimp;
  return t;
}
