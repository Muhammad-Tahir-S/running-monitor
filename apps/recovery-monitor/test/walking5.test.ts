// Round 5 review (I4, I5, I6, minor): walking HR like for like (reference cadence, hours of the day), which sessions
// start the 7-hour exclusion, a fixed walking band and a point-in-time walk/run split, and the local day of a minute
// without its own sample.
import { describe, expect, it } from 'vitest';
import { defaultConfig as c } from '../src/engine/config';
import { exclusionWorkouts, walkingHrFromSamples, walkingMinutes } from '../src/engine/walking';
import { cadenceSplitsInTime, runningMask, type RunSeries } from '../src/engine/runseries';

// a walk: `min` minutes from `start`; per minute a cadence (spm) and a heart rate (both may vary by minute)
type Walk = { start: number; min: number; spm: (m: number) => number; hr: (m: number) => number; every?: number; off?: number };
function raw(walks: Walk[]) {
  const S = { t: [] as number[], t2: [] as number[], v: [] as number[], src: [] as number[], off: [] as number[] };
  const H = { t: [] as number[], t2: [] as number[], v: [] as number[], src: [] as number[], off: [] as number[] };
  for (const w of walks)
    for (let m = 0; m < w.min; m++) {
      S.t.push(w.start + m * 60); S.t2.push(w.start + (m + 1) * 60); S.v.push(w.spm(m)); S.src.push(0); S.off.push(w.off ?? 0);
      for (let s = 5; s < 60; s += w.every ?? 20) {
        if ((m * 60 + s) % (w.every ?? 20) !== 5 % (w.every ?? 20) && (w.every ?? 20) > 60) continue;
        H.t.push(w.start + m * 60 + s); H.t2.push(w.start + m * 60 + s); H.v.push(w.hr(m)); H.src.push(0); H.off.push(w.off ?? 0);
      }
    }
  return { records: { StepCount: S, HeartRate: H }, sources: [{ isWatch: true }] } as never;
}
const wo = (id: number, type: string, t: number, t2: number) => ({ id, type, t, t2, off: 0 }) as never;
const day0 = 20000 * 86400;
const H = 3600;

describe('round 5: walking heart rate like for like', () => {
  it('I4: a faster walk is compared at the reference cadence (your within-walk slope)', () => {
    const walks: Walk[] = [];
    // 30 days of walks whose cadence alternates 95/105 spm within the walk, heart rate 0.5 bpm per spm (85 / 90 + …)
    for (let d = 0; d < 30; d++) walks.push({ start: day0 + d * 86400 + 9 * H, min: 40, spm: (m) => (m % 6 < 3 ? 95 : 105), hr: (m) => (m % 6 < 3 ? 87.5 : 92.5) });
    // then a brisk walk at 120 spm, 10 bpm higher: the same fitness at a faster pace
    walks.push({ start: day0 + 30 * 86400 + 9 * H, min: 40, spm: () => 120, hr: () => 100 });
    const r = walkingHrFromSamples(raw(walks), [], c);
    expect(r.cadenceSlope).toBeGreaterThan(0.4);
    expect(r.cadenceSlope).toBeLessThan(0.55);
    const late = r.values.get(20000 + 25)!, brisk = r.values.get(20000 + 30)!;
    expect(Math.abs(brisk - late)).toBeLessThan(1.5); // raw heart rate differs by about 10 bpm
  });
  it('I4: an evening-only walk is compared with your usual evening level (offset from earlier days only)', () => {
    const walks: Walk[] = [];
    for (let d = 0; d < 20; d++) {
      walks.push({ start: day0 + d * 86400 + 8 * H, min: 30, spm: () => 110, hr: () => 90 });
      walks.push({ start: day0 + d * 86400 + 19 * H, min: 30, spm: () => 110, hr: () => 96 }); // evenings run 6 bpm higher
    }
    walks.push({ start: day0 + 20 * 86400 + 19 * H, min: 30, spm: () => 110, hr: () => 96 }); // evening only
    const r = walkingHrFromSamples(raw(walks), [], c);
    const typical = r.values.get(20000 + 15)!, eveningOnly = r.values.get(20000 + 20)!;
    expect(Math.abs(eveningOnly - typical)).toBeLessThan(Math.abs(96 - typical) - 2);
    // point in time: the first days have no offset yet (nothing earlier to learn from)
    expect(r.values.get(20000)).toBe(90);
  });
  it('I5: the exclusion starts from session load, not workout type: yoga does not blank 7 hours, an easy run does', () => {
    const sessions = [
      { day: 20000, group: 'mind', workoutIds: [1], load: { load: 8 } }, // 20-min yoga
      { day: 20001, group: 'run', workoutIds: [2], load: { load: 45 } }, // easy run, P33 of 70
      { day: 20002, group: 'recovery', workoutIds: [3], load: { load: 0 } },
    ];
    const ex = exclusionWorkouts(sessions, () => 70, c);
    expect([...ex]).toEqual([2]);
    const walk = (d: number) => ({ start: day0 + d * 86400 + 12 * H, min: 20, spm: () => 110, hr: () => 95 });
    const wos = [wo(1, 'Yoga', day0 + 9 * H, day0 + 9.33 * H), wo(2, 'Running', day0 + 86400 + 9 * H, day0 + 86400 + 9.5 * H)];
    const r = walkingHrFromSamples(raw([walk(0), walk(1)]), wos, c, (w) => ex.has((w as { id: number }).id));
    expect(r.values.has(20000)).toBe(true); // 3 h after yoga: counted
    expect(r.values.has(20001)).toBe(false); // 2.5 h after the run: left out (the owner's 7-hour rule)
    expect(r.excludedMinutes).toBeGreaterThan(0);
    // a walking workout stays a measurement even when its session's load passes (a walk is the measurement, round 3)
    const brisk = walkingHrFromSamples(raw([{ start: day0 + 9 * H, min: 40, spm: () => 120, hr: () => 105 }, walk(0)]), [wo(5, 'Walking', day0 + 9 * H, day0 + 9 * H + 2400)], c, () => true);
    expect(brisk.excludedMinutes).toBe(0);
    expect(brisk.workoutMinutes).toBeGreaterThan(30);
  });
  it('I6: walking minutes use their own fixed band, whatever the run split', () => {
    const w = [{ start: day0 + 9 * H, min: 20, spm: () => 132, hr: () => 100 }];
    const a = walkingMinutes(raw(w), [], c).minutes.length;
    const b = walkingMinutes(raw(w), [], { ...c, performance: { ...c.performance, runCadenceSpm: 128 } }).minutes.length;
    expect(a).toBeGreaterThan(0);
    expect(b).toBe(a);
  });
  it('minor: a walking minute with no sample of its own takes the nearest sample’s time zone, not UTC', () => {
    // UTC+10: 14:30 UTC is 00:30 the next local day; heart rate only every few minutes
    const r = walkingMinutes(raw([{ start: day0 + 14.5 * H, min: 20, spm: () => 110, hr: () => 95, every: 180, off: 600 }]), [], c);
    expect(r.minutes.length).toBeGreaterThan(0);
    expect(new Set(r.minutes.map((m) => m.day))).toEqual(new Set([20001]));
  });
});

describe('round 5: the walk/run split is point in time', () => {
  const run = (id: number, t0: number, spm: number, walkSpm?: number): RunSeries => {
    const L = 1800;
    const cadence = Float64Array.from({ length: L }, (_, i) => (walkSpm && i % 600 >= 480 ? walkSpm : spm));
    const speed = Float64Array.from({ length: L }, (_, i) => (walkSpm && i % 600 >= 480 ? 5.5 : 10));
    return { workoutId: id, t0, L, speed, speedSource: 'samples', hr: new Float64Array(L).fill(NaN), hrDense: false, power: new Float64Array(L).fill(NaN), cadence, smooth: speed } as RunSeries;
  };
  it('I6: a later block of slow runs does not change the split, or the running seconds, of earlier runs', () => {
    const early = new Map<number, RunSeries>();
    for (let i = 0; i < 10; i++) early.set(i, run(i, day0 + i * 86400, 166, 128));
    cadenceSplitsInTime(early, c);
    const before = [...early.values()].map((r) => r.cadSplitSpm);
    const masks = [...early.values()].map((r) => runningMask(r, 7, 1, c).reduce((a, x) => a + x, 0));
    const all = new Map(early);
    for (let i = 10; i < 30; i++) all.set(i, run(i, day0 + i * 86400, 132, 104));
    for (const r of early.values()) delete r.cadSplitSpm;
    const final = cadenceSplitsInTime(all, c);
    expect([...early.values()].map((r) => r.cadSplitSpm)).toEqual(before);
    expect([...early.values()].map((r) => runningMask(r, 7, 1, c).reduce((a, x) => a + x, 0))).toEqual(masks);
    expect(final.value).not.toBe(before[before.length - 1]); // the split did move for later runs
    // round 6, M5: the first run has nothing before it, so its own cadence decides (not the 140 default)
    expect(all.get(0)!.cadSplitSpm).toBeLessThan(166);
    expect(all.get(0)!.cadSplitSpm).toBeGreaterThan(128);
  });
});
