// Walking heart rate as a recovery marker (round 3 R1, round 4 I4–I6, M4, round 5 I4–I6). Apple's daily "walking heart
// rate average" is one aggregate per day: walks just after a session, when heart rate is still raised by it, cannot be
// taken out of it. So the marker is computed from the watch's own heart-rate samples taken while walking:
//  - walking minutes: the watch's step cadence in [minSpm, maxSpm) over at least minCoverSec of the minute, in bouts
//    of at least minBoutMin consecutive minutes, the first skipFirstMin of each bout left out (heart rate is still
//    settling). The band is fixed: it does not follow the walk/run split learned from runs (round 5, I6);
//  - load: a workout (other than a measurement walk) whose session's own load is at least minLoadFracP33 × that day's
//    P33 cut of your training days (fallbackMinLoad while there is no cut) starts the exclusion, whatever its type, so
//    an easy run does and a stretch or yoga session does not (round 5, I5). Its own minutes are left out, and so is every minute within
//    postWorkoutExcludeH hours after its end, so a value 7+ hours after a session shows whether its effect has worn
//    off. Minutes inside any other workout that is not a measurement walk are left out too, with no window after;
//  - like for like (round 5, I4): each minute's heart rate is moved to a reference cadence (refSpm) with your own
//    within-walk heart-rate-per-step slope, and to the whole day's level with your own offset for its hours of the
//    day, both learned only from earlier days (point in time), so an evening walk after a session is compared with
//    your usual evening walks at the same cadence; the hour offsets come only from days clear of load (no session that
//    day or in the hourCleanH hours before; round 6, C1), so a post-session rise is never learned as an hour's level;
//  - weighting: each walking minute counts once, whatever the sampling rate: a stretch of consecutive minutes of the
//    same kind (background or walking workout) gets the median of its samples, weighted by its minutes; the day's
//    value is the weighted median;
//  - timing: on a day with a load session, the minutes 7+ hours after it (the post-session reading) are the day's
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
  /** the latest heart-rate-per-step slope (bpm per spm), the reference cadence, and the latest hour-of-day offsets
   * (bpm, by the hour each block starts) */
  cadenceSlope?: number;
  refSpm?: number;
  hourOffsets?: Record<string, number>;
}

/** One walking minute that counts: its time, local day and hour, cadence, heart-rate samples, and whether it is in a
 * walking workout. */
export interface WalkingMinute {
  t: number;
  day: number;
  hour: number;
  spm: number;
  hr: number[];
  inWorkout: boolean;
  /** the last load session ended on this minute's local day (7+ hours earlier) */
  postSameDay: boolean;
  /** hours since the last load session ended (Infinity when none has) */
  sinceLoadH: number;
}

/** A walking workout that is a measurement: a walk, not a hike, not longer than walkLoadMinMin. */
export const isMeasurementWalk = (w: RawWorkout, c: Config) => w.type === 'Walking' && !c.walkingHr.loadWalkTypes.includes(w.type) && (w.t2 - w.t) / 60 <= c.walkingHr.walkLoadMinMin;

/** Whether a workout starts the exclusion when nothing better is known (tests, and before sessions have loads): every
 * workout that is not a measurement walk. analyze passes the session-load rule instead (round 5, I5). */
export const isLoadWorkout = (w: RawWorkout, c: Config) => !isMeasurementWalk(w, c);

/** The workouts that start the 7-hour exclusion (round 5, I5): every workout of a session whose own load is at least
 * minLoadFracP33 × that day's P33 cut of your training days' load (fallbackMinLoad while there is no cut), whatever
 * the workout type. */
export function exclusionWorkouts(sessions: { day: number; group: string; workoutIds: number[]; load?: { load: number } }[], p33Of: (day: number) => number, c: Config): Set<number> {
  const k = c.walkingHr, out = new Set<number>();
  for (const s of sessions) {
    const l = s.load?.load ?? 0;
    const cut = p33Of(s.day);
    if (s.group !== 'recovery' && l > 0 && l >= (Number.isFinite(cut) ? k.minLoadFracP33 * cut : k.fallbackMinLoad)) for (const id of s.workoutIds) out.add(id);
  }
  return out;
}

export function walkingMinutes(raw: RawData, workouts: RawWorkout[], c: Config, isLoad: (w: RawWorkout) => boolean = (w) => isLoadWorkout(w, c)): { minutes: WalkingMinute[]; excludedMinutes: number; insideMinutes: number; loadDays: Set<number> } {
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
    if (spm >= k.minSpm && spm < k.maxSpm) walking.push(m);
  }
  walking.sort((a, b) => a - b);
  // load workouts (sorted by start) as disjoint merged spans [start, end) and [end, end + window), and the walking
  // workouts that are measurements
  // a measurement walk is never load, whatever its session (a walk is the measurement; round 3); other workouts are
  // load when their session's load says so (round 5, I5)
  const load = workouts.filter((w) => !isMeasurementWalk(w, c) && isLoad(w)).sort((a, b) => a.t - b.t);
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
  // inside: every workout that is not a measurement walk; after: load only
  const measure = (w: RawWorkout) => isMeasurementWalk(w, c);
  const inside = merge(workouts.filter((w) => !measure(w)).map((w) => [w.t, w.t2]));
  const after = merge(load.map((w) => [w.t, w.t2 + k.postWorkoutExcludeH * 3600]));
  const walks = merge(workouts.filter(measure).map((w) => [w.t, w.t2]));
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
          // the minute still counts for its stretch's weight, with no samples of its own; its time zone is the
          // nearest sample's (round 5: not UTC)
          const near = [idx[p - 1], idx[p]].filter((x) => x !== undefined).sort((x, y) => Math.abs(hrS.t[x] - t) - Math.abs(hrS.t[y] - t))[0];
          off = near !== undefined ? hrS.off[near] : NaN;
        }
        const last = pe > 0 ? ends[pe - 1] : null;
        const o = Number.isFinite(off) ? off : (last?.off ?? 0);
        const day = localDay(t, o);
        const hour = ((((t + o * 60) / 3600) % 24) + 24) % 24;
        const spm = (steps.get(walking[q])! / cover.get(walking[q])!) * 60;
        minutes.push({ t, day, hour, spm, hr, inWorkout: isWalkWorkout(t), postSameDay: !!last && localDay(last.t, last.off) === day, sinceLoadH: last ? (t - last.t) / 3600 : Infinity });
      }
    }
    i = j;
  }
  // the local days on which a load session started or ended
  const loadDays = new Set<number>();
  for (const w of load) {
    loadDays.add(localDay(w.t, w.off));
    loadDays.add(localDay(w.t2, w.off));
  }
  return { minutes, excludedMinutes, insideMinutes, loadDays };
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
export function dayValue(ms: WalkingMinute[], c: Config, adj: (m: WalkingMinute) => number = () => 0): number {
  const parts: { v: number; w: number }[] = [];
  let nS = 0;
  for (let i = 0; i < ms.length; ) {
    let j = i + 1;
    while (j < ms.length && ms[j].t === ms[j - 1].t + 60 && ms[j].inWorkout === ms[i].inWorkout) j++;
    const hr = ms.slice(i, j).flatMap((x) => x.hr.map((h) => h - adj(x)));
    if (hr.length) parts.push({ v: median(hr), w: j - i });
    nS += hr.length;
    i = j;
  }
  return nS >= c.walkingHr.minSamplesPerDay ? weightedMedian(parts) : NaN;
}

/** The hour-of-day block a minute falls in (the hour each block starts). */
const blockOf = (hour: number, starts: number[]) => {
  let b = starts[0];
  for (const h of starts) if (hour >= h) b = h;
  return hour < starts[0] ? starts[starts.length - 1] : b;
};

export function walkingHrFromSamples(raw: RawData, workouts: RawWorkout[], c: Config, isLoad?: (w: RawWorkout) => boolean) {
  const k = c.walkingHr;
  const { minutes, excludedMinutes, insideMinutes, loadDays } = walkingMinutes(raw, workouts, c, isLoad);
  const byDay = new Map<number, WalkingMinute[]>();
  for (const m of minutes) (byDay.get(m.day) || byDay.set(m.day, []).get(m.day)!).push(m);
  const values = new Map<number, number>();
  let backgroundMinutes = 0, workoutMinutes = 0, postSessionDays = 0;
  // like for like, point in time (round 5, I4): the slope and the hour offsets for a day come from earlier days only
  let sxy = 0, sxx = 0;
  const slopeNow = () => Math.max(k.slopeMin, Math.min(k.slopeMax, (sxy + k.slopePrior * k.slopePriorSxx) / (sxx + k.slopePriorSxx)));
  // per block, a day's block median minus its whole-day median, in day order (days are visited in order, so a moving
  // start pointer keeps the window)
  const contrasts = new Map<number, { day: number; d: number }[]>(k.hourBlocks.map((b) => [b, []]));
  const startAt = new Map<number, number>(k.hourBlocks.map((b) => [b, 0]));
  const offsetsAt = (day: number) => {
    const out = new Map<number, number>();
    for (const b of k.hourBlocks) {
      const xs = contrasts.get(b)!;
      let p = startAt.get(b)!;
      while (p < xs.length && xs[p].day < day - k.hourLookbackDays) p++;
      startAt.set(b, p);
      const w = xs.slice(p).filter((x) => x.day < day).map((x) => x.d);
      out.set(b, w.length >= k.hourMinDays ? median(w) : 0);
    }
    return out;
  };
  let slope = slopeNow(), offsets = new Map<number, number>();
  for (const d of [...byDay.keys()].sort((x, y) => x - y)) {
    const ms = byDay.get(d)!;
    slope = slopeNow();
    offsets = offsetsAt(d);
    const cad = (m: WalkingMinute) => slope * (m.spm - k.refSpm);
    const adj = (m: WalkingMinute) => cad(m) + (offsets.get(blockOf(m.hour, k.hourBlocks)) ?? 0);
    const post = ms.filter((m) => m.postSameDay);
    let use = post, v = post.length ? dayValue(post, c, adj) : NaN;
    if (Number.isFinite(v)) postSessionDays++;
    else {
      use = ms.filter((m) => !m.postSameDay);
      v = dayValue(use, c, adj);
    }
    if (Number.isFinite(v)) {
      values.set(d, v);
      for (const m of use) (m.inWorkout ? workoutMinutes++ : backgroundMinutes++);
    }
    // learn from this day for the days after it: within-bout cadence slope, and each hour block against the day
    const withHr = ms.filter((m) => m.hr.length);
    for (let i = 0; i < withHr.length; ) {
      let j = i + 1;
      while (j < withHr.length && withHr[j].t - withHr[j - 1].t <= 120 && withHr[j].inWorkout === withHr[i].inWorkout) j++;
      const bout = withHr.slice(i, j);
      if (bout.length >= 3) {
        const mx = bout.reduce((a, m) => a + m.spm, 0) / bout.length;
        const hy = bout.map((m) => median(m.hr));
        const my = hy.reduce((a, x) => a + x, 0) / hy.length;
        bout.forEach((m, q) => {
          sxy += (m.spm - mx) * (hy[q] - my);
          sxx += (m.spm - mx) ** 2;
        });
      }
      i = j;
    }
    // the hour offsets are learned only from days clear of load (round 6, C1): no load session on the day and none
    // ended within hourCleanH hours before any of its minutes. Otherwise a routine (a run every morning, a walk every
    // evening) makes the post-session rise look like "your evening level", and subtracting it cancels the signal
    const clean = !loadDays.has(d) && ms.every((m) => m.sinceLoadH >= k.hourCleanH);
    if (clean && withHr.length) {
      const atRef = withHr.map((m) => ({ b: blockOf(m.hour, k.hourBlocks), v: median(m.hr) - cad(m) }));
      const all = median(atRef.map((x) => x.v));
      for (const b of k.hourBlocks) {
        const xs = atRef.filter((x) => x.b === b).map((x) => x.v);
        if (xs.length >= k.hourMinMinutes) contrasts.get(b)!.push({ day: d, d: median(xs) - all });
      }
    }
  }
  slope = slopeNow();
  const last = byDay.size ? Math.max(...byDay.keys()) + 1 : 0;
  offsets = offsetsAt(last);
  return { values, excludedMinutes, insideMinutes, backgroundMinutes, workoutMinutes, postSessionDays, minutes, cadenceSlope: slope, refSpm: k.refSpm, hourOffsets: Object.fromEntries([...offsets].map(([b, v]) => [String(b), Math.round(v * 10) / 10])) };
}

/** The walking heart-rate marker: from the samples when the export has enough of them, else Apple's daily value. */
export function walkingHr(raw: RawData, workouts: RawWorkout[], appleDaily: Map<number, number>, c: Config, isLoad?: (w: RawWorkout) => boolean): WalkingHr {
  const s = walkingHrFromSamples(raw, workouts, c, isLoad);
  const info = { sampleDays: s.values.size, excludedMinutes: s.excludedMinutes, insideMinutes: s.insideMinutes, backgroundMinutes: s.backgroundMinutes, workoutMinutes: s.workoutMinutes, postSessionDays: s.postSessionDays, cadenceSlope: s.cadenceSlope, refSpm: s.refSpm, hourOffsets: s.hourOffsets };
  if (s.values.size >= c.walkingHr.minDays) return { values: s.values, source: 'samples', ...info };
  return { values: appleDaily, source: 'apple-daily', ...info };
}
