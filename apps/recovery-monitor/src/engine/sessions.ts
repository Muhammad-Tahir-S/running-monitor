// Sessions, personal reference values and the hard / long / hard+long / easy classification.
import type { Config } from './config';
import type { RawData, RawWorkout, Session, SessionClass, SessionPart } from './types';
import { dayToIso, localDay, localHour } from './time';
import { median } from './stats';
import { perSecondSpeed } from './parse/gpx';
import { groupOf, hasDistance, isTraining, type ActivityGroup } from './activity';
import type { Anchors } from './anchors';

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

/** Instantaneous heart rate from sources that are not the watch (a ring, a chest strap…), for the `_ext` markers. */
export function extHr(raw: RawData): HrSamples {
  const s = raw.records.HeartRate;
  const idx: number[] = [];
  for (let i = 0; i < s.t.length; i++) if (!raw.sources[s.src[i]]?.isWatch && Number.isFinite(s.v[i])) idx.push(i);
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
  /** the route's own points (epoch s, degrees), for where something happened (round 6, M4) */
  route?: { t: Float64Array; lat: Float64Array; lon: Float64Array };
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
    out.set(w.id, { workoutId: w.id, t0: ps.t0, speed: smooth5(ps.v), distKm: ps.distM / 1000, route: { t: r.t, lat: r.lat, lon: r.lon } });
  }
  return out;
}

/** Banister TRIMP per minute with given coefficients. */
export function trimpRateWith(hr: number, rest: number, max: number, coef: { a: number; b: number }): number {
  const x = Math.min(1, Math.max(0, (hr - rest) / (max - rest)));
  return x * coef.a * Math.exp(coef.b * x);
}

/** TRIMP per minute with the anchors (resting and max HR, sex coefficients) of the session's month. */
export function trimpRate(hr: number, A: Pick<Anchors, 'hrRest' | 'hrMax' | 'sex'>, c: Config): number {
  return trimpRateWith(hr, A.hrRest.value, A.hrMax.value, c.trimp[A.sex.value] ?? c.trimp.unknown);
}

export interface Refs {
  hrMax: number;
  hrRest: number;
  fastKmh: number;
  homeTz: string | null;
  hrMaxNote: string;
}

/** Instantaneous (span < 5 s) watch samples inside [t, t2]: indices into `hr`. */
function denseRange(hr: HrSamples, w: RawWorkout): { a: number; b: number; dense: boolean } {
  const a = lowerBound(hr.t, w.t), b = lowerBound(hr.t, w.t2 + 1);
  let inst = 0;
  for (let i = a; i < b; i++) if (hr.span[i] < 5) inst++;
  return { a, b, dense: w.durationMin > 0 && inst / w.durationMin >= 4 };
}

/** Best rolling mean of heart rate over `sec` seconds from instantaneous samples, needing `cover` of the window
 * filled and no gap over `maxGap` seconds. Samples are held until the next one (at most maxGap). */
export function bestHrWindow(ts: ArrayLike<number>, vs: ArrayLike<number>, sec: number, maxGap: number, cover: number): number {
  let best = NaN;
  // per-second grid
  if (ts.length < 2) return NaN;
  const t0 = ts[0], L = Math.floor(ts[ts.length - 1] - t0) + 1;
  if (L < sec) return NaN;
  const g = new Float64Array(L).fill(NaN);
  for (let i = 0; i < ts.length; i++) {
    const a = Math.floor(ts[i] - t0);
    const nx = i + 1 < ts.length ? ts[i + 1] - t0 : a + 1;
    if (nx - a > maxGap) {
      g[a] = vs[i];
      continue;
    }
    for (let s = a; s < Math.min(L, Math.floor(nx)); s++) g[s] = vs[i];
  }
  let sum = 0, n = 0;
  for (let i = 0; i < L; i++) {
    if (Number.isFinite(g[i])) {
      sum += g[i];
      n++;
    }
    if (i >= sec && Number.isFinite(g[i - sec])) {
      sum -= g[i - sec];
      n--;
    }
    if (i >= sec - 1 && n >= cover * sec) {
      const m = sum / n;
      if (!(m <= best)) best = m;
    }
  }
  return best;
}

/**
 * Sessions without classification: workouts merged into sessions, their groups, minutes, distances, efforts and
 * the per-workout heart-rate facts the personal anchors need (30-s peak, best 20 minutes, last 20 minutes). Load,
 * minutes above thresholds and the class need the anchors, and are filled by classifySessions.
 */
export function assembleSessions(raw: RawData, workouts: RawWorkout[], hr: HrSamples, gps: Map<number, RunGps>, c: Config, appEfforts?: { start: string; effort: number }[]): Session[] {
  // ratings made in the app, by workout start (to the minute); they fill unrated workouts only
  const appEff = new Map((appEfforts ?? []).filter((x) => Number.isFinite(x.effort) && x.effort >= 1 && x.effort <= 10).map((x) => [Math.floor(Date.parse(x.start) / 60000), x.effort]));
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
  const stopMs = c.structure.split.stopKmh / 3.6;

  // effort scores: Apple writes one per workout with the workout's own start time; your rating beats the estimate
  const effortIndex = (type: string) => {
    const r = raw.records[type];
    if (!r) return [] as [number, number][];
    return r.t.map((t, i) => [t, r.v[i]] as [number, number]).filter(([, v]) => Number.isFinite(v)).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  };
  const userEff = effortIndex('WorkoutEffortScore'), estEff = effortIndex('EstimatedWorkoutEffortScore');
  const effortFor = (w: RawWorkout): { v: number; src: 'you' | 'app' | 'apple' | 'none' } => {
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
    // precedence: your rating on the watch, then your rating in this app, then Apple's estimate
    const u = find(userEff);
    if (Number.isFinite(u)) return { v: u, src: 'you' };
    const a = appEff.get(Math.floor((w.t * 1000) / 60000));
    if (a !== undefined) return { v: a, src: 'app' };
    const e = find(estEff);
    return Number.isFinite(e) ? { v: e, src: 'apple' } : { v: NaN, src: 'none' };
  };

  /** Apple's average and peak heart rate, or, when a workout has dense samples but no such statistic, the same
   * figures from the samples (time-weighted, as for TRIMP). */
  const withHrStats = (w: RawWorkout): RawWorkout => {
    if (Number.isFinite(w.hrAvg)) return w;
    const { a, b, dense } = denseRange(hr, w);
    if (!dense) return w;
    let sum = 0, tot = 0, peak = -Infinity;
    for (let i = a; i < b; i++) {
      const dt = Math.min(i + 1 < b ? hr.t[i + 1] - hr.t[i] : 5, 30);
      sum += hr.v[i] * dt;
      tot += dt;
      peak = Math.max(peak, hr.v[i]);
    }
    return tot > 0 ? { ...w, hrAvg: sum / tot, hrMax: peak } : w;
  };
  return groups.map((g0, id) => {
    const g = g0.map(withHrStats);
    const runs = g.filter((w) => w.type === 'Running');
    const runMin = runs.reduce((s, w) => s + w.durationMin, 0);
    const withHr = runs.filter((w) => Number.isFinite(w.hrAvg));
    const wsum = withHr.reduce((s, w) => s + w.durationMin, 0);
    const runHrAvg = wsum > 0 ? withHr.reduce((s, w) => s + w.hrAvg * w.durationMin, 0) / wsum : NaN;
    const main = [...withHr].sort((a, b) => b.durationMin - a.durationMin || a.id - b.id)[0];
    const runHrMax = withHr.length ? Math.max(...withHr.map((w) => w.hrMax)) : NaN;
    let runKm = 0, best60 = NaN;
    const movingAll: number[] = [];
    const partMoving = new Map<number, number>();
    const partKm = new Map<number, number>();
    for (const w of g) {
      if (w.type === 'Running' || !gps.has(w.id)) continue;
      const mv = Array.from(gps.get(w.id)!.speed).filter((v) => Number.isFinite(v) && v >= stopMs);
      if (mv.length >= 60) partMoving.set(w.id, median(mv) * 3.6);
    }
    for (const w of runs) {
      const movBefore = movingAll.length, kmBefore = runKm;
      const gp = gps.get(w.id);
      // GPS distance unless it is clearly broken (e.g. an indoor run with a static route)
      const gpsOk = gp && (!Number.isFinite(w.distKm) || gp.distKm >= 0.5 * w.distKm);
      if (gp && !gpsOk && Number.isFinite(w.distKm)) runKm += w.distKm;
      if (gp) {
        if (gpsOk) runKm += gp.distKm;
        const v = gp.speed;
        for (let i = 0; i < v.length; i++) if (Number.isFinite(v[i]) && v[i] >= stopMs) movingAll.push(v[i]);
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
      partKm.set(w.id, runKm - kmBefore);
      const mv = movingAll.slice(movBefore);
      if (mv.length >= 60) partMoving.set(w.id, median(mv) * 3.6);
    }
    // heart-rate mode, histograms and the per-workout heart-rate facts for the anchors
    let hrMode: Session['hrMode'] = 'none';
    let denseAll = true, anyHr = false;
    const hists = new Map<number, number[]>();
    const facts = new Map<number, { dense: boolean; hr30Max: number; hr20Best: number; last20: number }>();
    for (const w of g) {
      const { a, b, dense } = denseRange(hr, w);
      const f = { dense, hr30Max: NaN, hr20Best: NaN, last20: NaN };
      if (dense) {
        anyHr = true;
        const secs = new Map<number, number>();
        const ts: number[] = [], vs: number[] = [];
        for (let i = a; i < b; i++) {
          const dt = Math.min(i + 1 < b ? hr.t[i + 1] - hr.t[i] : 5, 30);
          const bpm = Math.round(hr.v[i]);
          secs.set(bpm, (secs.get(bpm) || 0) + dt);
          if (hr.span[i] < 5) {
            ts.push(hr.t[i]);
            vs.push(hr.v[i]);
          }
        }
        f.hr30Max = bestHrWindow(ts, vs, 30, c.anchors.maxGapSec, 0.9);
        f.hr20Best = bestHrWindow(ts, vs, 20 * 60, c.anchors.maxGapSec, 0.9);
        const t20 = w.t2 - 20 * 60;
        const last = vs.filter((_, i) => ts[i] >= t20);
        if (w.durationMin >= 20 && last.length >= 4 * 20) f.last20 = last.reduce((x, y) => x + y, 0) / last.length;
        if (secs.size) {
          const ks = [...secs.keys()].sort((x, y) => x - y);
          const h = [ks[0]];
          for (let bpm = ks[0]; bpm <= ks[ks.length - 1]; bpm++) h.push(Math.round(secs.get(bpm) || 0));
          hists.set(w.id, h);
        }
      } else {
        if (w.type === 'Running' || Number.isFinite(w.hrAvg)) denseAll = false;
        if (Number.isFinite(w.hrAvg)) anyHr = true;
      }
      facts.set(w.id, f);
    }
    if (anyHr) hrMode = denseAll ? 'dense' : 'averaged';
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
    const rank = { you: 0, app: 1, apple: 2, none: 3 } as const;
    const effBest = effList.sort((x, y) => (x.src === y.src ? y.v - x.v : rank[x.src] - rank[y.src]))[0];
    const first = g[0];
    const wx = runs.find((w) => Number.isFinite(w.tempC)) ?? g.find((w) => Number.isFinite(w.tempC));
    const hour = localHour(first.t, first.off);
    const day = localDay(first.t, first.off);
    const mainW = group === 'run' ? mainRun : groupMain;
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
      mainHrAvg: mainW ? mainW.hrAvg : NaN,
      mainMin: mainW ? mainW.durationMin : NaN,
      mainWorkoutId: mainW ? mainW.id : -1,
      runHrMax,
      fastMin: 0,
      best60Kmh: best60 * 3.6,
      medMovingKmh: movingAll.length ? median(movingAll) * 3.6 : NaN,
      trimp: 0,
      trimpSource: (anyHr ? (denseAll ? 'samples' : [...facts.values()].some((f) => f.dense) ? 'mixed' : 'workout-average') : 'none') as Session['trimpSource'],
      minAbove: {},
      hrMode,
      tempC: wx ? wx.tempC : NaN,
      humidity: wx ? wx.humidity : NaN,
      typMin: NaN,
      typKm: NaN,
      crit: { atThreshold: false, nearThreshold: false, effort: false, effortContradicted: false, longByTime: false, longByDist: false, longAbs: false },
      parts: g.map((w): SessionPart => ({
        type: w.type,
        min: w.durationMin,
        km: w.type === 'Running' ? partKm.get(w.id) ?? NaN : w.distKm,
        hrAvg: w.hrAvg,
        hrMax: w.hrMax,
        movingKmh: partMoving.get(w.id) ?? NaN,
        fastMin: 0,
        effort: effs.get(w.id)!.v,
        trimp: NaN,
        hrHist: hists.get(w.id) ?? [],
        watch: raw.sources[w.src]?.isWatch ?? false,
        dense: facts.get(w.id)!.dense,
        hr30Max: facts.get(w.id)!.hr30Max,
        hr20Best: facts.get(w.id)!.hr20Best,
        last20: facts.get(w.id)!.last20,
      })),
      cls: 'other' as SessionClass,
      counts: true,
      excluded: false,
    };
  });
}

/** The sport key of a session for threshold anchors: run, cycle, or other. */
export const sportKey = (group: string): 'run' | 'cycle' | 'other' => (group === 'run' ? 'run' : group === 'cycle' ? 'cycle' : 'other');

/**
 * TRIMP, minutes above the personal thresholds and the class, with the anchors of each session's own month
 * (METHOD §3). Hard = at least `hardAtLtMin` minutes at or above LTHR (or 0.97 × critical speed), or
 * `hardNearLtMin` minutes at or above 0.95 × LTHR; an effort rating of 7+ counts unless dense heart rate shows
 * fewer than `effortContradictMin` minutes above the easy ceiling, which gives "hard (by your rating)".
 */
export function classifySessions(
  sessions: Session[],
  workoutsById: Map<number, RawWorkout>,
  hr: HrSamples,
  anchorsAt: (day: number) => Anchors,
  speedAbove: (workoutId: number, kmh: number) => number, // seconds of smoothed speed at or above kmh
  c: Config,
): void {
  const k = c.classify;
  for (const s of sessions) {
    const A = anchorsAt(s.day);
    const cs = A.cs.value;
    s.trimpCoef = A.sex.value;
    // TRIMP and minutes above thresholds, part by part
    let trimp = 0;
    const minAbove = { easyCeil: 0, lt95: 0, lt100: 0, csHard: 0 };
    for (let pi = 0; pi < s.workoutIds.length; pi++) {
      const w = workoutsById.get(s.workoutIds[pi]);
      const part = s.parts[pi];
      if (!w) continue;
      const pSport = sportKey(groupOf(w.type));
      const pl = A.lthr[pSport].value, pe = A.easyCeiling[pSport].value;
      if (part.dense) {
        const { a, b } = denseRange(hr, w);
        let tr = 0;
        for (let i = a; i < b; i++) {
          const dt = Math.min(i + 1 < b ? hr.t[i + 1] - hr.t[i] : 5, 30) / 60;
          tr += dt * trimpRate(hr.v[i], A, c);
          if (groupOf(w.type) !== 'recovery') {
            if (hr.v[i] >= pe) minAbove.easyCeil += dt;
            if (hr.v[i] >= k.hardNearLtFrac * pl) minAbove.lt95 += dt;
            if (hr.v[i] >= pl) minAbove.lt100 += dt;
          }
        }
        part.trimp = tr;
        trimp += tr;
      } else if (Number.isFinite(w.hrAvg)) {
        part.trimp = w.durationMin * trimpRate(w.hrAvg, A, c);
        trimp += part.trimp;
      } else part.trimp = NaN;
      if (w.type === 'Running' && Number.isFinite(cs)) {
        part.fastMin = speedAbove(w.id, c.zones.speedHardFrac * cs) / 60;
        minAbove.csHard += part.fastMin;
      } else part.fastMin = 0;
    }
    s.trimp = trimp;
    s.minAbove = minAbove;
    s.fastMin = minAbove.csHard;
    s.anchorsAsOf = A.asOf;
  }
  // typical length per activity group (median of that group's previous sessions) and classification
  const trainingSessions = sessions.filter((s) => s.group !== 'recovery' && s.groupMin >= c.sessions.minRunMin);
  for (const s of sessions) {
    if (s.group === 'recovery' || s.groupMin < c.sessions.minRunMin) {
      s.cls = 'other';
      continue;
    }
    const A = anchorsAt(s.day);
    const sport = sportKey(s.group);
    const lthr = A.lthr[sport].value;
    const same = trainingSessions.filter((p) => p.group === s.group && p.day < s.day);
    const prev = same.filter((p) => p.day >= s.day - k.typicalWindowDays);
    const pool = prev.length >= k.typicalMinSessions ? prev : same;
    s.typMin = pool.length ? median(pool.map((p) => p.groupMin)) : NaN;
    const kms = pool.map((p) => p.groupKm).filter((x) => x > 0);
    s.typKm = hasDistance(s.group) && kms.length ? median(kms) : NaN;
    const hasHr = Number.isFinite(s.groupHrMax) || Number.isFinite(s.mainHrAvg);
    if (!hasHr && !Number.isFinite(s.effort)) {
      s.cls = s.group === 'walk' ? 'other' : 'nodata';
      continue;
    }
    const m = s.minAbove;
    const dense = s.hrMode === 'dense';
    const avgAt = !dense && Number.isFinite(s.mainHrAvg) && s.mainHrAvg >= lthr && s.mainMin >= k.hardAtLtMin;
    const avgNear = !dense && Number.isFinite(s.mainHrAvg) && s.mainHrAvg >= k.hardNearLtFrac * lthr && s.mainMin >= k.hardNearLtMin;
    s.crit.atThreshold = m.lt100 >= k.hardAtLtMin || m.csHard >= k.hardAtLtMin || avgAt;
    s.crit.nearThreshold = m.lt95 >= k.hardNearLtMin || avgNear;
    s.crit.effort = Number.isFinite(s.effort) && s.effort >= k.effortHard;
    s.crit.effortContradicted = s.crit.effort && dense && m.easyCeil < k.effortContradictMin && !s.crit.atThreshold && !s.crit.nearThreshold;
    const minKm = s.group === 'run' ? k.longMinKm : k.longMinKmByGroup[s.group];
    const absMin = s.group === 'run' ? k.longAbsMin : k.longAbsMinByGroup[s.group];
    // walks are long only by distance or absolute time (an hour's stroll is not a long session)
    s.crit.longByTime = s.group !== 'walk' && Number.isFinite(s.typMin) && s.groupMin >= k.longRel * s.typMin && s.groupMin >= k.longMinMin;
    s.crit.longByDist = minKm !== undefined && Number.isFinite(s.typKm) && s.groupKm >= k.longRel * s.typKm && s.groupKm >= minKm;
    s.crit.longAbs = absMin !== undefined && s.groupMin >= absMin;
    const hardPhys = s.crit.atThreshold || s.crit.nearThreshold;
    const hard = hardPhys || (s.crit.effort && !s.crit.effortContradicted);
    s.hardByRating = s.crit.effortContradicted;
    const long = s.crit.longByTime || s.crit.longByDist || s.crit.longAbs;
    s.cls = hard && long ? 'hard+long' : hard ? 'hard' : long ? 'long' : s.group === 'walk' ? 'other' : 'easy';
  }
}

export const DEMANDING: SessionClass[] = ['hard', 'hard+long', 'long'];

/** Training load of a session: its session load (METHOD §5; recovery-group parts excluded), or, for sessions from
 * older analyses, the TRIMP of every part except yoga, stretching and cooldowns. The one definition used by the
 * weekly, monthly and 7-day load figures. */
export function trainingLoad(s: Session): number {
  if (s.load) return s.load.load;
  if (!s.parts?.length) return Number.isFinite(s.trimp) && s.group !== 'recovery' ? s.trimp : 0;
  let t = 0;
  for (const p of s.parts) if (groupOf(p.type) !== 'recovery' && Number.isFinite(p.trimp)) t += p.trimp;
  return t;
}
