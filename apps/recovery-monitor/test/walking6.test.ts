// Round 6 review (C1): walking HR hour-of-day offsets must not learn the post-session rise as "your evening level".
import { describe, expect, it } from 'vitest';
import { defaultConfig as c } from '../src/engine/config';
import { walkingHrFromSamples } from '../src/engine/walking';
import { cadenceSplitsInTime, runningMask, type RunSeries } from '../src/engine/runseries';

type Walk = { start: number; min: number; spm: () => number; hr: () => number };
function raw(walks: Walk[]) {
  const S = { t: [] as number[], t2: [] as number[], v: [] as number[], src: [] as number[], off: [] as number[] };
  const H = { t: [] as number[], t2: [] as number[], v: [] as number[], src: [] as number[], off: [] as number[] };
  for (const w of walks)
    for (let m = 0; m < w.min; m++) {
      S.t.push(w.start + m * 60); S.t2.push(w.start + (m + 1) * 60); S.v.push(w.spm()); S.src.push(0); S.off.push(0);
      for (let s = 5; s < 60; s += 20) { H.t.push(w.start + m * 60 + s); H.t2.push(w.start + m * 60 + s); H.v.push(w.hr()); H.src.push(0); H.off.push(0); }
    }
  return { records: { StepCount: S, HeartRate: H }, sources: [{ isWatch: true }] } as never;
}
const wo = (id: number, t: number, t2: number) => ({ id, type: 'Running', t, t2, off: 0 }) as never;
const day0 = 20000 * 86400, H = 3600;
const mean = (x: number[]) => x.reduce((a, b) => a + b, 0) / x.length;

/** a fixed routine: a run at 07:00 on `train(d)` days, walks at 06:00 (morMin) and 19:00 (eveMin); the evening walk
 * after a run is `rise` bpm higher; `eveLevel` is a real time-of-day effect (evenings higher on every day) */
function routine(opts: { days?: number; train: (d: number) => boolean; morMin: number; eveMin: number; rise: number; eveLevel?: number }) {
  const walks: Walk[] = [], wos: unknown[] = [], trainDays = new Set<number>();
  for (let d = 0; d < (opts.days ?? 120); d++) {
    const t = opts.train(d);
    if (t) trainDays.add(d);
    walks.push({ start: day0 + d * 86400 + 6 * H, min: opts.morMin, spm: () => 110, hr: () => 90 });
    walks.push({ start: day0 + d * 86400 + 19 * H, min: opts.eveMin, spm: () => 110, hr: () => 90 + (opts.eveLevel ?? 0) + (t ? opts.rise : 0) });
    if (t) wos.push(wo(1000 + d, day0 + d * 86400 + 7 * H, day0 + d * 86400 + 7.75 * H));
  }
  const r = walkingHrFromSamples(raw(walks), wos as never, c, () => true);
  const tr: number[] = [], rs: number[] = [];
  for (let d = 60; d < (opts.days ?? 120); d++) {
    const v = r.values.get(20000 + d);
    if (v !== undefined) (trainDays.has(d) ? tr : rs).push(v);
  }
  return { r, diff: mean(tr) - mean(rs) };
}

describe('round 6 C1: hour offsets come only from days clear of load', () => {
  it('reviewer repro: run 07:00 six days a week, walks 06:00 (40 min) and 19:00 (20 min), +6 bpm after a run: the rise is kept', () => {
    const { r, diff } = routine({ train: (d) => d % 7 !== 6, morMin: 40, eveMin: 20, rise: 6 });
    expect(diff).toBeGreaterThanOrEqual(0.8 * 6);
    expect(r.hourOffsets?.['19'] ?? 0).toBe(0); // no clean day in a 6-a-week routine: nothing learned, nothing subtracted
  });
  it('the same with other walk lengths (the result must not depend on them)', () => {
    for (const [morMin, eveMin] of [[20, 30], [30, 30], [60, 15]]) {
      const { diff } = routine({ train: (d) => d % 7 !== 6, morMin, eveMin, rise: 6 });
      expect(diff).toBeGreaterThanOrEqual(0.8 * 6);
    }
  });
  it('a real evening level is still learned from clean days and the post-session rise survives on top', () => {
    // train on 2 days of each week (back to back): the other days from 48 h after are clean; evenings are 5 bpm
    // higher every day. (Spread over 3+ days a week, no day is 48 h clear: offsets then stay 0, i.e. no correction.)
    const { r, diff } = routine({ train: (d) => [0, 1].includes(d % 7), morMin: 30, eveMin: 30, rise: 6, eveLevel: 5 });
    expect(r.hourOffsets?.['19']).toBeGreaterThan(1.5); // learned from clean days (block minus whole-day median)
    expect(diff).toBeGreaterThanOrEqual(0.8 * 6);
  });
});

describe('round 6 M5: the walk/run split of the first runs', () => {
  // a run–walker: 8 min running at 134 spm and 10 km/h, 2 min walking at 100 spm and 5.5 km/h
  const rw = (id: number, t0: number): RunSeries => {
    const L = 1800;
    const walk = (i: number) => i % 600 >= 480;
    const cadence = Float64Array.from({ length: L }, (_, i) => (walk(i) ? 100 : 134));
    const speed = Float64Array.from({ length: L }, (_, i) => (walk(i) ? 5.5 : 10));
    return { workoutId: id, t0, L, speed, speedSource: 'samples', hr: new Float64Array(L).fill(NaN), hrDense: false, power: new Float64Array(L).fill(NaN), cadence, smooth: speed } as RunSeries;
  };
  it('the first run of a run–walker at 134 spm counts its running as running (its own cadence, not the 140 default)', () => {
    const s = new Map([[1, rw(1, day0)], [2, rw(2, day0 + 86400)]]);
    cadenceSplitsInTime(s, c);
    const first = s.get(1)!;
    expect(first.cadSplitSpm).toBeLessThanOrEqual(134);
    expect(first.cadSplitSpm).toBeGreaterThan(100);
    const runningSec = runningMask(first, 7, 1, c).reduce((a, x) => a + x, 0);
    expect(runningSec).toBeGreaterThan(0.6 * 1800); // ~80% of the run is running
  });
});
