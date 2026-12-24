// Nights (keyed by the local day you woke up) and the overnight / daily marker values.
import type { Config } from './config';
import type { RawData, Series } from './types';
import { DAY, localDay, localHour } from './time';
import { lowerBound, type HrSamples } from './sessions';
import { mean, median } from './stats';

export interface Night {
  day: number; // wake day
  sleepStart: number;
  sleepEnd: number;
  asleepH: number;
  deepH: number;
  remH: number;
  awakeH: number;
  intervals: [number, number][];
  values: Record<string, number>;
}

const ASLEEP = new Set(['AsleepCore', 'AsleepDeep', 'AsleepREM', 'AsleepUnspecified', 'Asleep']);

export function buildNights(raw: RawData, hr: HrSamples, c: Config): Night[] {
  const wk = raw.workouts.map((w) => [w.t, w.t2 + 900] as [number, number]).sort((x, y) => x[0] - y[0]);
  const wStart = Float64Array.from(wk.map((w) => w[0]));
  const wEndMax = new Float64Array(wk.length);
  wk.forEach((w, i) => (wEndMax[i] = Math.max(w[1], i ? wEndMax[i - 1] : -Infinity)));
  const inWorkout = (t: number) => {
    const j = lowerBound(wStart, t + 1e-9) - 1;
    return j >= 0 && wEndMax[j] >= t;
  };
  const sl = raw.sleep;
  const idx: number[] = [];
  const seen = new Set<string>();
  // watch sleep only, unless the export has none: then any source (a phone, a ring) gives nights and sleep hours
  const anyWatchSleep = sl.src.some((s, i) => raw.sources[s]?.isWatch && ASLEEP.has(sl.stage[i]));
  for (let i = 0; i < sl.t.length; i++) {
    if (anyWatchSleep && !raw.sources[sl.src[i]]?.isWatch) continue;
    const key = `${sl.t[i]}|${sl.t2[i]}|${sl.stage[i]}`;
    if (seen.has(key)) continue;
    seen.add(key);
    idx.push(i);
  }
  idx.sort((a, b) => sl.t[a] - sl.t[b] || a - b);
  // group records into sleep sessions
  type Sess = { recs: number[]; end: number };
  const sess: Sess[] = [];
  for (const i of idx) {
    const last = sess[sess.length - 1];
    if (last && sl.t[i] - last.end <= c.nights.sessionGapMin * 60) {
      last.recs.push(i);
      last.end = Math.max(last.end, sl.t2[i]);
    } else sess.push({ recs: [i], end: sl.t2[i] });
  }
  const byDay = new Map<number, Night>();
  for (const s of sess) {
    let asleep = 0, deep = 0, rem = 0, awake = 0, first = Infinity, last = -Infinity;
    const intervals: [number, number][] = [];
    let off = 0;
    for (const i of s.recs) {
      const h = (sl.t2[i] - sl.t[i]) / 3600;
      const st = sl.stage[i];
      if (ASLEEP.has(st)) {
        asleep += h;
        if (st === 'AsleepDeep') deep += h;
        if (st === 'AsleepREM') rem += h;
        first = Math.min(first, sl.t[i]);
        last = Math.max(last, sl.t2[i]);
        intervals.push([sl.t[i], sl.t2[i]]);
        off = sl.off[i];
      } else if (st === 'Awake') awake += h;
    }
    if (asleep <= 0) continue;
    const mid = (first + last) / 2;
    const midHour = localHour(mid, off);
    if (!(midHour >= 20 || midHour < 12)) continue; // naps are not nights
    const day = localDay(mid + 10 * 3600, off);
    const n = byDay.get(day);
    if (n) {
      n.asleepH += asleep; n.deepH += deep; n.remH += rem; n.awakeH += awake;
      n.sleepStart = Math.min(n.sleepStart, first); n.sleepEnd = Math.max(n.sleepEnd, last);
      n.intervals.push(...intervals);
    } else byDay.set(day, { day, sleepStart: first, sleepEnd: last, asleepH: asleep, deepH: deep, remH: rem, awakeH: awake, intervals, values: {} });
  }
  const nights = [...byDay.values()].sort((a, b) => a.day - b.day);

  // records attached to each night's window
  const inWindow = (s: Series, n: Night, watchOnly = true) => {
    const out: number[] = [];
    for (let i = 0; i < s.t.length; i++) {
      // series are not sorted; this is called on small series only
      if (s.t[i] >= n.sleepStart && s.t[i] <= n.sleepEnd && Number.isFinite(s.v[i]) && (!watchOnly || raw.sources[s.src[i]]?.isWatch)) out.push(i);
    }
    return out;
  };
  const sortedIdx = (s: Series) => s.t.map((_, i) => i).sort((a, b) => s.t[a] - s.t[b] || a - b);
  const respIdx = sortedIdx(raw.records.RespiratoryRate);
  const respT = respIdx.map((i) => raw.records.RespiratoryRate.t[i]);
  const spoIdx = sortedIdx(raw.records.OxygenSaturation);
  const spoT = spoIdx.map((i) => raw.records.OxygenSaturation.t[i]);
  const hrvIdx = sortedIdx(raw.hrv);
  const hrvT = hrvIdx.map((i) => raw.hrv.t[i]);
  const slice = (ts: number[], ids: number[], a: number, b: number) => ids.slice(lowerBound(ts, a), lowerBound(ts, b + 1));

  for (const n of nights) {
    const v = n.values;
    v.asleep_h = n.asleepH;
    v.deep_h = n.deepH;
    v.rem_h = n.remH;
    // overnight HR from instantaneous watch samples inside asleep intervals, skipping any sample
    // during a workout or the 15 minutes after it (a sleep record can overlap an early run)
    const samples: number[] = [];
    for (const [a, b] of n.intervals.sort((x, y) => x[0] - y[0])) {
      for (let i = lowerBound(hr.t, a); i < hr.t.length && hr.t[i] <= b; i++) if (hr.span[i] < 5 && !inWorkout(hr.t[i])) samples.push(hr.v[i]);
    }
    if (samples.length >= c.nights.minHrSamples && n.asleepH >= c.nights.minAsleepH) {
      v.night_hr = mean(samples);
      let low = Infinity;
      for (let i = 4; i < samples.length; i++) low = Math.min(low, (samples[i] + samples[i - 1] + samples[i - 2] + samples[i - 3] + samples[i - 4]) / 5);
      v.night_hr_low = low;
      v.night_hr_n = samples.length;
    }
    const resp = slice(respT, respIdx, n.sleepStart, n.sleepEnd).filter((i) => raw.sources[raw.records.RespiratoryRate.src[i]]?.isWatch).map((i) => raw.records.RespiratoryRate.v[i]);
    if (resp.length >= 5) v.night_resp = median(resp);
    const spo = slice(spoT, spoIdx, n.sleepStart, n.sleepEnd).map((i) => raw.records.OxygenSaturation.v[i]).filter(Number.isFinite);
    if (spo.length >= 3) v.night_spo2 = median(spo) * (median(spo) <= 1 ? 100 : 1);
    const hv = slice(hrvT, hrvIdx, n.sleepStart, n.sleepEnd);
    const sdnn = hv.map((i) => raw.hrv.v[i]).filter((x) => x > 0);
    if (sdnn.length) v.night_lnsdnn = mean(sdnn.map(Math.log));
    const rm = hv.map((i) => raw.hrv.rmssd[i]).filter((x) => x > 0);
    if (rm.length) v.night_lnrmssd = mean(rm.map(Math.log));
  }
  // one-per-night records, assigned by the local day they end
  const byEndDay = (s: Series) => {
    const m = new Map<number, number[]>();
    for (let i = 0; i < s.t.length; i++) {
      if (!Number.isFinite(s.v[i])) continue;
      const d = localDay(s.t2[i], s.off[i]);
      (m.get(d) || m.set(d, []).get(d)!).push(s.v[i]);
    }
    return m;
  };
  const temp = byEndDay(raw.records.AppleSleepingWristTemperature);
  const bd = byEndDay(raw.records.AppleSleepingBreathingDisturbances);
  for (const n of nights) {
    if (temp.has(n.day)) n.values.wrist_temp = mean(temp.get(n.day)!);
    if (bd.has(n.day)) n.values.breath_dist = mean(bd.get(n.day)!);
  }
  void inWindow;
  void DAY;
  return nights;
}

/** One value per local day (start day) for daily Apple metrics, watch sources only. */
export function dailyValues(raw: RawData, type: string): Map<number, number> {
  const s = raw.records[type];
  const m = new Map<number, number[]>();
  for (let i = 0; i < s.t.length; i++) {
    if (!Number.isFinite(s.v[i]) || !raw.sources[s.src[i]]?.isWatch) continue;
    const d = localDay(s.t[i], s.off[i]);
    (m.get(d) || m.set(d, []).get(d)!).push(s.v[i]);
  }
  const out = new Map<number, number>();
  for (const [d, v] of m) out.set(d, mean(v));
  return out;
}

/**
 * Overnight markers from other devices (a ring, a strap): sleeping HR, its floor and breathing rate, computed only
 * from non-watch sources and only on nights without the watch's own value. They are separate markers (`_ext`) and
 * are never mixed with watch values. Returns the values by wake day and the main source's name.
 */
export function extNightValues(raw: RawData, ext: HrSamples, watchNights: Night[], c: Config): { values: Map<number, Record<string, number>>; source: string | null } {
  const sl = raw.sleep;
  const watchHrDays = new Set(watchNights.filter((n) => Number.isFinite(n.values.night_hr ?? NaN)).map((n) => n.day));
  const watchRespDays = new Set(watchNights.filter((n) => Number.isFinite(n.values.night_resp ?? NaN)).map((n) => n.day));
  const idx: number[] = [];
  const srcCount = new Map<number, number>();
  for (let i = 0; i < sl.t.length; i++) {
    if (raw.sources[sl.src[i]]?.isWatch || !ASLEEP.has(sl.stage[i])) continue;
    idx.push(i);
    srcCount.set(sl.src[i], (srcCount.get(sl.src[i]) ?? 0) + 1);
  }
  const values = new Map<number, Record<string, number>>();
  if (!idx.length) return { values, source: null };
  const mainSrc = [...srcCount].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0][0];
  idx.sort((a, b) => sl.t[a] - sl.t[b] || a - b);
  type Sess = { recs: number[]; end: number };
  const sess: Sess[] = [];
  for (const i of idx) {
    const last = sess[sess.length - 1];
    if (last && sl.t[i] - last.end <= c.nights.sessionGapMin * 60) {
      last.recs.push(i);
      last.end = Math.max(last.end, sl.t2[i]);
    } else sess.push({ recs: [i], end: sl.t2[i] });
  }
  const resp = raw.records.RespiratoryRate;
  const respIdx = resp.t.map((_, i) => i).filter((i) => !raw.sources[resp.src[i]]?.isWatch && Number.isFinite(resp.v[i])).sort((a, b) => resp.t[a] - resp.t[b] || a - b);
  const respT = respIdx.map((i) => resp.t[i]);
  for (const s of sess) {
    let asleep = 0, first = Infinity, last = -Infinity, off = 0;
    const ivs: [number, number][] = [];
    for (const i of s.recs) {
      asleep += (sl.t2[i] - sl.t[i]) / 3600;
      first = Math.min(first, sl.t[i]);
      last = Math.max(last, sl.t2[i]);
      ivs.push([sl.t[i], sl.t2[i]]);
      off = sl.off[i];
    }
    const mid = (first + last) / 2;
    const midHour = localHour(mid, off);
    if (!(midHour >= 20 || midHour < 12)) continue;
    const day = localDay(mid + 10 * 3600, off);
    const v: Record<string, number> = values.get(day) ?? {};
    if (!watchHrDays.has(day)) {
      const samples: number[] = [];
      for (const [a, b] of ivs.sort((x, y) => x[0] - y[0])) for (let i = lowerBound(ext.t, a); i < ext.t.length && ext.t[i] <= b; i++) if (ext.span[i] < 5) samples.push(ext.v[i]);
      if (samples.length >= c.nights.minHrSamples && asleep >= c.nights.minAsleepH) {
        v.night_hr_ext = mean(samples);
        let low = Infinity;
        for (let i = 4; i < samples.length; i++) low = Math.min(low, (samples[i] + samples[i - 1] + samples[i - 2] + samples[i - 3] + samples[i - 4]) / 5);
        v.night_hr_low_ext = low;
      }
    }
    if (!watchRespDays.has(day)) {
      const r = respIdx.slice(lowerBound(respT, first), lowerBound(respT, last + 1)).map((i) => resp.v[i]);
      if (r.length >= 5) v.night_resp_ext = median(r);
    }
    if (Object.keys(v).length) values.set(day, v);
  }
  return { values, source: raw.sources[mainSrc]?.name ?? null };
}
