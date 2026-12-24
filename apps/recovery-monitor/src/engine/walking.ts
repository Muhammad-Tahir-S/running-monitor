// Walking heart rate as a recovery marker (round 3 R1, round 4 I4–I6, M4). Apple's daily "walking heart rate average"
// is one aggregate per day: walks just after a session, when heart rate is still raised by it, cannot be taken out of
// it. So the marker is computed from the watch's own heart-rate samples taken while walking:
//  - walking minutes: the watch's step cadence in [minSpm, runCadenceSpm) over at least minCoverSec of the minute,
//    in bouts of at least minBoutMin consecutive minutes, the first skipFirstMin of each bout left out (heart rate is
//    still settling);
//  - load workouts: every workout that is not a walk, hikes (loadWalkTypes) and walking workouts longer than
//    walkLoadMinMin. Their own minutes are left out, and so is every minute within postWorkoutExcludeH hours after
//    their end, so a value 7+ hours after a session shows whether its effect has worn off. Each walking minute keeps
//    its hours since the end of the last load workout;
//  - weighting: each walking minute counts once, whatever the sampling rate (the watch samples every few seconds in
//    a workout and every few minutes outside one): a stretch of consecutive minutes of the same kind (background or
//    walking workout) gets the median of its samples, weighted by its minutes; the day's value is the weighted median;
//  - timing: on a day with a load workout, the minutes 7+ hours after it (the post-session reading) are the day's
//    value when there are enough of them; otherwise the day's other walking minutes.
// With fewer than minDays such days in the export, Apple's daily value is used instead, labelled as such.
import type { Config } from './config';
import type { RawData, RawWorkout } from './types';
import { watchSteps } from './runseries';
import { localDay } from './time';
import { median } from './stats';

export interface WalkingHr {
  /** the day's value (bpm) by local day */
  values: Map<number, number>;
  /** 'samples': from the watch's walking minutes; 'apple-daily': Apple's daily average (fallback) */
  source: 'samples' | 'apple-daily';
  /** days with a value from the samples (also when the fallback is used) */
  sampleDays: number;
  /** walking minutes left out because they were within postWorkoutExcludeH after a load workout */
  excludedMinutes: number;
  /** walking minutes inside load workouts (hikes, long walks, other activities), left out */
  insideMinutes: number;
  /** walking minutes used, outside workouts and in (short) walking workouts */
  backgroundMinutes: number;
  workoutMinutes: number;
  /** days whose value is the post-session reading (7+ h after a load workout that day) */
  postSessionDays: number;
}

/** One walking minute that counts: its time, local day, heart-rate samples, whether it is in a walking workout,
 * and the hours since the end of the last load workout (Infinity if none). */
export interface WalkingMinute {
  t: number;
  day: number;
  hr: number[];
  inWorkout: boolean;
  hoursSince: number;
  /** the last load workout ended on this minute's local day (7+ hours earlier) */
  postSameDay: boolean;
}

/** Whether a workout is load for this marker (not a measurement walk). */
export const isLoadWorkout = (w: RawWorkout, c: Config) => {
  const k = c.walkingHr;
  if (k.loadWalkTypes.includes(w.type)) return true;
  if (w.type !== 'Walking') return true;
  return (w.t2 - w.t) / 60 > k.walkLoadMinMin;
};

export function walkingMinutes(raw: RawData, workouts: RawWorkout[], c: Config): { minutes: WalkingMinute[]; excludedMinutes: number; insideMinutes: number } {
  const k = c.walkingHr;
  const st = watchSteps(raw, k.stepMaxSpanSec);
  // steps and covered seconds per minute (epoch minute)
  const steps = new Map<number, number>(), cover = new Map<number, number>();
  for (let i = 0; i < st.t.length; i++) {
    const a = st.t[i], b = st.t2[i], rate = st.v[i] / (b - a);
    for (let m = Math.floor(a / 60); m <= Math.floor((b - 1e-9) / 60); m++) {
      const o = Math.min(b, (m + 1) * 60) - Math.max(a, m * 60);
      if (o <= 0) continue;
      steps.set(m, (steps.get(m) ?? 0) + rate * o);
      cover.set(m, (cover.get(m) ?? 0) + o);
    }
  }
  const walking: number[] = [];
  for (const [m, cov] of cover) {
    if (cov < k.minCoverSec) continue;
    const spm = (steps.get(m)! / cov) * 60;
    if (spm >= k.minSpm && spm < c.performance.runCadenceSpm) walking.push(m);
  }
  walking.sort((a, b) => a - b);
  // load workouts (sorted by start) as disjoint merged spans [start, end) and [end, end + window), and the walking
  // workouts that are measurements
  const load = workouts.filter((w) => isLoadWorkout(w, c)).sort((a, b) => a.t - b.t);
  const merge = (xs: [number, number][]) => {
    xs.sort((a, b) => a[0] - b[0]);
    const out: [number, number][] = [];
    for (const x of xs) {
      const l = out[out.length - 1];
      if (l && x[0] <= l[1]) l[1] = Math.max(l[1], x[1]);
      else out.push([x[0], x[1]]);
    }
    return out;
  };
  const inside = merge(load.map((w) => [w.t, w.t2]));
  const after = merge(load.map((w) => [w.t, w.t2 + k.postWorkoutExcludeH * 3600]));
  const walks = merge(workouts.filter((w) => !isLoadWorkout(w, c)).map((w) => [w.t, w.t2]));
  const ends = load.map((w) => ({ t: w.t2, off: w.off })).sort((a, b) => a.t - b.t);
  // a moving pointer over sorted spans (minutes are visited in order)
  const cursor = (spans: [number, number][]) => {
    let p = 0;
    return (t: number) => {
      while (p < spans.length && spans[p][1] <= t) p++;
      return p < spans.length && spans[p][0] <= t;
    };
  };
  const isInside = cursor(inside), isAfter = cursor(after), isWalkWorkout = cursor(walks);
  let pe = 0;
  // heart-rate samples from the watch, sorted
  const hrS = raw.records.HeartRate;
  const idx: number[] = [];
  for (let i = 0; i < hrS.t.length; i++) if (raw.sources[hrS.src[i]]?.isWatch && Number.isFinite(hrS.v[i])) idx.push(i);
  idx.sort((a, b) => hrS.t[a] - hrS.t[b] || a - b);
  const minutes: WalkingMinute[] = [];
  let excludedMinutes = 0, insideMinutes = 0, p = 0;
  for (let i = 0; i < walking.length; ) {
    // one bout of consecutive walking minutes [i, j)
    let j = i + 1;
    while (j < walking.length && walking[j] === walking[j - 1] + 1) j++;
    if (j - i >= k.minBoutMin) {
      for (let q = i + k.skipFirstMin; q < j; q++) {
        const t = walking[q] * 60;
        while (pe < ends.length && ends[pe].t <= t) pe++;
        if (isInside(t)) {
          insideMinutes++;
          continue;
        }
        if (isAfter(t)) {
          excludedMinutes++;
          continue;
        }
        while (p < idx.length && hrS.t[idx[p]] < t) p++;
        const hr: number[] = [];
        let off = 0;
        for (let r = p; r < idx.length && hrS.t[idx[r]] < t + 60; r++) {
          hr.push(hrS.v[idx[r]]);
          off = hrS.off[idx[r]];
        }
        if (!hr.length) {
          // the minute still counts for its stretch's weight, with no samples of its own
          off = NaN;
        }
        const last = pe > 0 ? ends[pe - 1] : null;
        const o = Number.isFinite(off) ? off : (last?.off ?? 0);
        const day = localDay(t, o);
        minutes.push({ t, day, hr, inWorkout: isWalkWorkout(t), hoursSince: last ? (t - last.t) / 3600 : Infinity, postSameDay: !!last && localDay(last.t, last.off) === day });
      }
    }
    i = j;
  }
  return { minutes, excludedMinutes, insideMinutes };
}

/** Weighted median: the smallest value whose cumulative weight reaches half the total. */
function weightedMedian(xs: { v: number; w: number }[]): number {
  const s = [...xs].sort((a, b) => a.v - b.v);
  const tot = s.reduce((a, x) => a + x.w, 0);
  let acc = 0;
  for (const x of s) {
    acc += x.w;
    if (acc >= tot / 2) return x.v;
  }
  return NaN;
}

/** A day's value from its minutes: stretches of consecutive minutes of the same kind, each the median of its
 * samples, weighted by its minutes. NaN with fewer than minSamplesPerDay samples. */
export function dayValue(ms: WalkingMinute[], c: Config): number {
  const parts: { v: number; w: number }[] = [];
  let nS = 0;
  for (let i = 0; i < ms.length; ) {
    let j = i + 1;
    while (j < ms.length && ms[j].t === ms[j - 1].t + 60 && ms[j].inWorkout === ms[i].inWorkout) j++;
    const hr = ms.slice(i, j).flatMap((x) => x.hr);
    if (hr.length) parts.push({ v: median(hr), w: j - i });
    nS += hr.length;
    i = j;
  }
  return nS >= c.walkingHr.minSamplesPerDay ? weightedMedian(parts) : NaN;
}

export function walkingHrFromSamples(raw: RawData, workouts: RawWorkout[], c: Config) {
  const { minutes, excludedMinutes, insideMinutes } = walkingMinutes(raw, workouts, c);
  const byDay = new Map<number, WalkingMinute[]>();
  for (const m of minutes) (byDay.get(m.day) || byDay.set(m.day, []).get(m.day)!).push(m);
  const values = new Map<number, number>();
  let backgroundMinutes = 0, workoutMinutes = 0, postSessionDays = 0;
  for (const [d, ms] of byDay) {
    const post = ms.filter((m) => m.postSameDay);
    let use = post, v = post.length ? dayValue(post, c) : NaN;
    if (Number.isFinite(v)) postSessionDays++;
    else {
      use = ms.filter((m) => !m.postSameDay);
      v = dayValue(use, c);
    }
    if (!Number.isFinite(v)) continue;
    values.set(d, v);
    for (const m of use) (m.inWorkout ? workoutMinutes++ : backgroundMinutes++);
  }
  return { values, excludedMinutes, insideMinutes, backgroundMinutes, workoutMinutes, postSessionDays, minutes };
}

/** The walking heart-rate marker: from the samples when the export has enough of them, else Apple's daily value. */
export function walkingHr(raw: RawData, workouts: RawWorkout[], appleDaily: Map<number, number>, c: Config): WalkingHr {
  const s = walkingHrFromSamples(raw, workouts, c);
  const info = { sampleDays: s.values.size, excludedMinutes: s.excludedMinutes, insideMinutes: s.insideMinutes, backgroundMinutes: s.backgroundMinutes, workoutMinutes: s.workoutMinutes, postSessionDays: s.postSessionDays };
  if (s.values.size >= c.walkingHr.minDays) return { values: s.values, source: 'samples', ...info };
  return { values: appleDaily, source: 'apple-daily', ...info };
}
