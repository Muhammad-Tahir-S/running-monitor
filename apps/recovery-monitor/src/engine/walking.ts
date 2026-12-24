// Walking heart rate as a recovery marker (round 3, R1). Apple's daily "walking heart rate average" is one aggregate per
// day: walks just after a session, when heart rate is still raised by it, cannot be taken out of it. So the marker is
// computed from the watch's own heart-rate samples taken while walking:
//  - walking minutes: the watch's step cadence in [minSpm, runCadenceSpm) over at least minCoverSec of the minute,
//    in bouts of at least minBoutMin consecutive minutes, the first skipFirstMin of each bout left out (heart rate is
//    still settling);
//  - outside workouts (walking workouts count: they are walks), and never within postWorkoutExcludeH hours after the
//    end of a workout (walks excepted: a walk is the measurement, not the load), so a value 7+ hours after a session
//    shows whether its effect has worn off;
//  - the day's value is the median of those samples (at least minSamplesPerDay).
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
  /** walking minutes left out because they were within postWorkoutExcludeH after a workout */
  excludedMinutes: number;
}

export function walkingHrFromSamples(raw: RawData, workouts: RawWorkout[], c: Config): { values: Map<number, number>; excludedMinutes: number } {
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
  const walking = new Set<number>();
  for (const [m, cov] of cover) {
    if (cov < k.minCoverSec) continue;
    const spm = (steps.get(m)! / cov) * 60;
    if (spm >= k.minSpm && spm < c.performance.runCadenceSpm) walking.add(m);
  }
  // blocked minutes: inside a workout that is not a walk, or within the exclusion window after any non-walk workout
  const spans: [number, number][] = [];
  for (const w of workouts) {
    const isWalk = w.type === 'Walking' || w.type === 'Hiking';
    if (!isWalk) spans.push([w.t, w.t2 + k.postWorkoutExcludeH * 3600]);
  }
  spans.sort((a, b) => a[0] - b[0]);
  const blocked = (t: number) => {
    for (const [a, b] of spans) {
      if (a > t) break;
      if (t < b) return true;
    }
    return false;
  };
  // heart-rate samples from the watch, sorted
  const hrS = raw.records.HeartRate;
  const idx: number[] = [];
  for (let i = 0; i < hrS.t.length; i++) if (raw.sources[hrS.src[i]]?.isWatch && Number.isFinite(hrS.v[i])) idx.push(i);
  idx.sort((a, b) => hrS.t[a] - hrS.t[b] || a - b);
  const byDay = new Map<number, number[]>();
  let excludedMinutes = 0;
  const mins = [...walking].sort((a, b) => a - b);
  let p = 0;
  for (let i = 0, start = 0; i < mins.length; i++) {
    if (i === 0 || mins[i] !== mins[i - 1] + 1) start = i;
    let end = i;
    while (end + 1 < mins.length && mins[end + 1] === mins[end] + 1) end++;
    if (end - start + 1 < k.minBoutMin || i - start < k.skipFirstMin) continue;
    const m = mins[i];
    if (blocked(m * 60)) {
      excludedMinutes++;
      continue;
    }
    while (p < idx.length && hrS.t[idx[p]] < m * 60) p++;
    for (let q = p; q < idx.length && hrS.t[idx[q]] < (m + 1) * 60; q++) {
      const j = idx[q];
      const d = localDay(hrS.t[j], hrS.off[j]);
      (byDay.get(d) || byDay.set(d, []).get(d)!).push(hrS.v[j]);
    }
  }
  const values = new Map<number, number>();
  for (const [d, xs] of byDay) if (xs.length >= k.minSamplesPerDay) values.set(d, median(xs));
  return { values, excludedMinutes };
}

/** The walking heart-rate marker: from the samples when the export has enough of them, else Apple's daily value. */
export function walkingHr(raw: RawData, workouts: RawWorkout[], appleDaily: Map<number, number>, c: Config): WalkingHr {
  const s = walkingHrFromSamples(raw, workouts, c);
  if (s.values.size >= c.walkingHr.minDays) return { values: s.values, source: 'samples', sampleDays: s.values.size, excludedMinutes: s.excludedMinutes };
  return { values: appleDaily, source: 'apple-daily', sampleDays: s.values.size, excludedMinutes: s.excludedMinutes };
}
